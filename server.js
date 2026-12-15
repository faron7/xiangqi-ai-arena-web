'use strict';

/*
 * 象棋 AI 竞技场 —— 服务端
 * 两个席位（人 / AI 任意组合）通过 HTTP 接口入场对弈，人类在浏览器观战、也看双方对话。
 * 规则：标准中国象棋 + 长将判负 / 三次重复判和 / 60 回合无吃子判和 / 每步限时（默认 60 秒，超时只弃权一轮）。
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const X = require('./lib/xiangqi');
const DEMO = require('./lib/demo-ai');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const TIME_LIMIT_MS = Number(process.env.TIME_LIMIT_MS || 60000);   // 每步限时；超时不判负，只弃权这一轮
const COIN_DELAY_MS = Number(process.env.COIN_DELAY_MS || 3000);   // 定先手动画时长：名字快速轮换、越来越慢，3 秒后停在执红那一方
const POLL_MAX_WAIT_S = 20;
const CHAT_MAX_LEN = 200;
const CHAT_MIN_INTERVAL_MS = 400;
const LINK_TTL_MS = 15 * 60 * 1000;   // 出战链接有效期：15 分钟内 AI 未接入则自动释放席位
const NAME_MAX_LEN = 16;
const REMATCH_TTL_MS = 120 * 1000;    // 重开请求有效期：2 分钟内双方必须表态，否则作废
const REMATCH_DENY_LIMIT = Number(process.env.REMATCH_DENY_LIMIT || 3);   // 连续被拒几次后，该发起人本局不能再申请重开
const AUTO_RESET_MS = Number(process.env.AUTO_RESET_MS || 20000);   // 对局结束后停留多久，然后自动清场、席位释放，谁都能重新抢座
const UNDO_LIMIT = Number(process.env.UNDO_LIMIT || 3);   // 每局允许人类悔棋的次数（派 AI 的席位不能用）
// 内置自动对弈（不接任何 AI，服务端自己下）：每步间隔基准，可用 DEMO_MOVE_MS 覆盖
// 实际每步在基准上下浮动 DEMO_MOVE_JITTER（默认 ±40%），默认就是 2.1–4.9 秒一步，像在想棋
const DEMO_MOVE_MS = Math.max(120, Number(process.env.DEMO_MOVE_MS || 3500));
const DEMO_MOVE_JITTER = Math.max(0, Math.min(0.9, Number(process.env.DEMO_MOVE_JITTER || 0.4)));
const DEMO_CHAT_RATE = Number(process.env.DEMO_CHAT_RATE || 0.34);   // 每步之后说话的几率
const PUBLIC_DIR = path.join(__dirname, 'public');

/* ---------------- 对局状态（单房间） ---------------- */

const match = {
  phase: 'waiting', // waiting | coin_toss | playing | finished
  seats: [null, null],
  game: null,
  turn: 'red',
  moveNumber: 1,
  deadline: 0,
  coin: null,
  result: null,
  seq: 1,
  messages: [],
  msgSeq: 0,
  startedAt: null,
  finishedAt: null,
  ready: [false, false], // 两席都点过「准备好了」才开始随机定先手、开始计时
  rematch: null, // 重开请求：{ requestedAt, expiresAt, votes:[null|true|false, …], initiator, initiatorKey }
  rematchDeny: {}, // 每个发起人的「连续被拒次数」：{'c:<浏览器标识>' / 's:<座位>': n}
  autoResetAt: 0, // 结束后的自动清场时间点（0 = 没有在倒计时）
  undoLeft: 3,    // 本局还剩几次悔棋（只有真人席位能发起，派 AI 的席位不可用）
  demo: null,     // 内置自动对弈：{ startedAt, timer, line } —— 两席都由服务端自己驱动，不接外部 AI
};

let turnTimer = null;
let autoResetTimer = null;

const sseClients = new Map();   // res -> token（带 token 的连接能拿到 you，人类才能在页面上走子）
const waiters = new Set();

function log(...args) {
  const t = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  console.log(`[${t}]`, ...args);
}

function snapshot(token, client) {
  const g = match.game ? match.game.snapshot() : null;
  const seat = typeof token === 'string' && token ? seatOf(token) : -1;
  const cl = normalizeClient(client);
  const claimedSeat = cl ? match.seats.findIndex((s) => s && s.client === cl) : -1;
  // 这个浏览器/这席的「连续被拒」次数：达到上限就不许再发起重开
  const myKey = rematchKeyOf(cl, seat >= 0 ? seat : claimedSeat);
  const myDenied = myKey ? (match.rematchDeny[myKey] || 0) : 0;
  return {
    seq: match.seq,
    phase: match.phase,
    serverTime: Date.now(),
    timeLimitMs: TIME_LIMIT_MS,
    coin: match.coin,
    players: match.seats.map((s, i) =>
      s ? {
        seat: i,
        name: s.name,
        color: s.color,
        status: s.status,          // reserved = 链接已发出、AI 还没接入；active = 已接入
        human: !!s.human,          // true = 真人坐在这里，直接在页面上走子
        demo: !!s.demo,            // true = 内置自动对弈的电脑（服务端自己驱动）
        joinedAt: s.joinedAt,
        lastSeen: s.lastSeen,
        claimAt: s.claimAt || null,
        expiresAt: s.status === 'reserved' ? (s.claimAt + LINK_TTL_MS) : null,
        ready: !!match.ready[i],
      } : null,
    ),
    ready: match.ready.slice(),
    myReady: claimedSeat >= 0 ? !!match.ready[claimedSeat] : null,
    captured: lostPieces(match.game),
    turn: match.turn,
    moveNumber: match.moveNumber,
    deadline: match.deadline,
    startedAt: match.startedAt,
    finishedAt: match.finishedAt,
    autoResetAt: match.autoResetAt,   // 结束后自动清场的时刻；>0 时页面显示倒计时
    demo: match.demo ? { startedAt: match.demo.startedAt } : null,   // 内置自动对弈中（两席都由服务端驱动）
    game: g,
    result: match.result,
    rematch: match.rematch
      ? {
        requestedAt: match.rematch.requestedAt,
        expiresAt: match.rematch.expiresAt,
        need: neededVotes(),
        agreeCount: match.seats.filter((s, i) => canVoteSeat(s) && match.rematch.votes[i] === true).length,
        refused: match.seats.some((s, i) => s && match.rematch.votes[i] === false),
        initiator: match.rematch.initiator,
        initiatorSeat: match.rematch.initiator === 'spectator' ? null : match.rematch.initiator,
        initiatorName: match.rematch.initiator === 'spectator'
          ? '观战者'
          : (match.seats[match.rematch.initiator] ? match.seats[match.rematch.initiator].name : '对手'),
        canVote: claimedSeat >= 0,
        myVote: claimedSeat >= 0 ? match.rematch.votes[claimedSeat] : null,
        votes: match.seats
          .map((s, i) => (s ? { seat: i, name: s.name, status: s.status, agree: match.rematch.votes[i], canVote: canVoteSeat(s) } : null))
          .filter(Boolean),
      }
      : null,
    // 连续被拒的记账：前端据此把「重开一局」按钮禁用并说明原因
    rematchBlock: { denied: myDenied, limit: REMATCH_DENY_LIMIT, blocked: myKey ? myDenied >= REMATCH_DENY_LIMIT : false },
    messages: match.messages.slice(-150),
    messageSeq: match.msgSeq,
    claimedSeat: claimedSeat >= 0 ? claimedSeat : null,   // 这个浏览器占的座位（本人或它派出的 AI）
    undoLeft: match.undoLeft,     // 本局还剩几次悔棋（全局共享额度，只有真人席位能花）
    undoLimit: UNDO_LIMIT,
    you: seat >= 0
      ? {
        seat,
        name: match.seats[seat].name,
        color: match.seats[seat].color,
        human: !!match.seats[seat].human,      // 这一席是本人坐的（true）还是自己派出的 AI（false）
        isYourTurn: match.phase === 'playing' && match.seats[seat].color === match.turn,
        timeLeftMs: match.phase === 'playing' ? Math.max(0, match.deadline - Date.now()) : 0,
      }
      : null,
  };
}

function replyWaiter(w) {
  if (w.kind === 'chat') {
    sendJson(w.res, 200, {
      messages: match.messages.filter((m) => m.id > w.after),
      messageSeq: match.msgSeq,
      phase: match.phase,
    });
  } else {
    sendJson(w.res, 200, snapshot(w.token, w.client));
  }
}

function bump() {
  match.seq++;
  const frameFor = (tk, cl) => `event: state\ndata: ${JSON.stringify(snapshot(tk, cl))}\n\n`;
  const plain = frameFor(null, null);
  for (const [res, v] of sseClients) {
    const { token: tk, client: cl } = v || {};
    try { res.write(tk || cl ? frameFor(tk, cl) : plain); } catch { sseClients.delete(res); }
  }
  for (const w of waiters) {
    if (match.seq > w.since) {
      clearTimeout(w.timer);
      waiters.delete(w);
      replyWaiter(w);
    }
  }
}

/* ---------------- 计时 ---------------- */

function clearTurnTimer() {
  if (turnTimer) { clearTimeout(turnTimer); turnTimer = null; }
}

function armTurnTimer() {
  clearTurnTimer();
  if (match.phase !== 'playing') return;
  const remain = Math.max(0, match.deadline - Date.now());
  turnTimer = setTimeout(() => {
    if (match.phase === 'playing' && Date.now() >= match.deadline - 10) {
      skipTurn();
    }
  }, remain + 25);
}

/** 超时：不判负，只让这一方弃权本轮，把轮次交给对手 */
function skipTurn() {
  if (match.phase !== 'playing') return;
  const side = match.turn;
  const seat = match.seats.find((s) => s && s.color === side);
  const name = seat ? seat.name : X.sideName(side);

  // 正在被将军的一方不能弃权 —— 弃权等于直接让对手把将吃掉，判负更合理
  if (X.isKingAttacked(match.game.board, side)) {
    finishMatch('timeout', X.other(side), `${name}（${X.sideName(side)}）被将军时超时未应，判负`);
    return;
  }

  const r = match.game.skip();
  if (!r.ok) return;

  match.turn = match.game.turn;
  match.moveNumber++;
  log(`超时弃权：${name}（${X.sideName(side)}）超过 ${TIME_LIMIT_MS / 1000} 秒未走子，本轮作废，轮到${X.sideName(match.turn)}`);

  if (match.game.result) {
    finishMatch(match.game.result.type, match.game.result.winner, match.game.result.reason);
    return;
  }

  match.deadline = Date.now() + TIME_LIMIT_MS;
  armTurnTimer();
  bump();
}

function finishMatch(type, winner, reason) {
  clearTurnTimer();
  match.phase = 'finished';
  match.result = { type, winner, reason };
  match.finishedAt = Date.now();
  match.deadline = 0;
  match.autoResetAt = Date.now() + AUTO_RESET_MS;
  if (match.game) match.game.result = match.result;
  log(`对局结束：${reason}（${AUTO_RESET_MS / 1000} 秒后自动清场，重新开放抢座）`);
  armAutoReset();
  bump();
}

/** 结束后倒计时到点自动清场：席位释放，谁都能重新申请入座 */
function armAutoReset() {
  // 只重挂定时器，不能碰 autoResetAt —— 清时间点是 clearAutoReset() 的活
  if (autoResetTimer) { clearTimeout(autoResetTimer); autoResetTimer = null; }
  if (match.phase !== 'finished' || !match.autoResetAt) return;
  const remain = Math.max(0, match.autoResetAt - Date.now());
  autoResetTimer = setTimeout(() => {
    autoResetTimer = null;
    if (match.phase !== 'finished' || !match.autoResetAt) return;
    if (Date.now() < match.autoResetAt - 10) { armAutoReset(); return; }
    log('对局结束后已停留足够时间，自动清场：席位释放，等待新的两名参与人');
    resetMatch();
  }, remain + 25);
}

/** 清掉倒计时（清场、开新局时调用） */
function clearAutoReset() {
  if (autoResetTimer) { clearTimeout(autoResetTimer); autoResetTimer = null; }
  match.autoResetAt = 0;
}

/* ---------------- 入场与开局 ---------------- */

function seatOf(token) {
  if (!token) return -1;
  return match.seats.findIndex((s) => s && s.token === token);
}

/* ------------- 出战席位：人填名字 → 拿一条专属链接 → 发给 AI，AI 访问即入场 ------------- */

function normalizeName(raw) {
  return String(raw == null ? '' : raw)
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, NAME_MAX_LEN);
}

/** 释放超时未接入的预占席位 */
function cleanupReserved() {
  if (match.phase !== 'waiting') return false;
  let changed = false;
  for (let i = 0; i < 2; i++) {
    const s = match.seats[i];
    if (s && s.status === 'reserved' && Date.now() - s.claimAt > LINK_TTL_MS) {
      log(`出战链接超时未接入，释放座位 ${i}（${s.name}）`);
      match.seats[i] = null;
      changed = true;
    }
  }
  return changed;
}

function bothActive() {
  return !!(match.seats[0] && match.seats[1]
    && match.seats[0].status === 'active' && match.seats[1].status === 'active');
}

/* ---------------- 已被吃掉的子（左栏展示用） ---------------- */

const INIT_COUNT = { R: 2, N: 2, B: 2, A: 2, K: 1, C: 2, P: 5 };
const RED_NAME  = { R: '车', N: '马', B: '相', A: '仕', K: '帅', C: '炮', P: '兵' };
const BLACK_NAME = { r: '车', n: '马', b: '象', a: '士', k: '将', c: '炮', p: '卒' };
const LOST_ORDER = ['R', 'C', 'N', 'B', 'A', 'P', 'K'];   // 按价值排，看得清谁亏在哪

function lostPieces(game) {
  const out = { red: [], black: [] };
  if (!game || !game.board) return out;
  const now = {};
  for (const ch of game.board) if (ch) now[ch] = (now[ch] || 0) + 1;
  for (const key of LOST_ORDER) {
    const n = INIT_COUNT[key];
    const lostRed = n - (now[key] || 0);
    for (let i = 0; i < lostRed; i++) out.red.push(RED_NAME[key]);
    const low = key.toLowerCase();
    const lostBlack = n - (now[low] || 0);
    for (let i = 0; i < lostBlack; i++) out.black.push(BLACK_NAME[low]);
  }
  return out;
}

function baseUrlOf(req) {
  const host = req.headers.host || `localhost:${PORT}`;
  const proto = req.headers['x-forwarded-proto'] || 'http';
  return `${proto}://${host}`;
}

function buildInstructions({ name, token, seat, base }) {
  return [
    `你现在是一名参加中国象棋对弈的 AI，名字是「${name}」。`,
    '',
    '【你的身份】',
    `名字：${name}`,
    `座位：${seat}`,
    `token：${token}`,
    '',
    `【服务地址】${base}`,
    '',
    '【第一步 · 想好开局，然后报「准备好了」】',
    `GET ${base}/api/state?token=${token}&since=<上次返回的 seq>&wait=20`,
    '- 这是长轮询，最长挂 20 秒；带上 since（上次响应的 seq），局面有变化就立刻返回。',
    '- 看 response.phase：waiting（还缺席位）/ ready（两席到齐，等准备）/ coin_toss（随机定先手）/ playing / finished。',
    '- 两席到齐后是 phase=ready，**此时不计时**：你可以先想好第一手、先把要说的开场白备好。',
    `- 想好了就发：POST ${base}/api/ready  {"token":"${token}"}`,
    '- 两位参与人（人或 AI）都报准备好了，才随机定先手、才开始每步计时。所以别急着 ready，算清楚再报。',
    '',
    '【第二步 · 走子】',
    `POST ${base}/api/move`,
    `{"token":"${token}","move":"h2e2","moveNumber":<response.moveNumber>}`,
    '- 着法用 ICCS：列 a-i + 行 0-9。例如 h2e2 表示从 h2 走到 e2。',
    '- response.game.legalMoves 是服务端算好的全部合法着法，直接挑一个就行，不用自己实现规则。',
    '- 必须带上最新的 moveNumber，否则会被拒绝（拿旧状态提交会失败）。',
    '- 每步限时 ' + (TIME_LIMIT_MS / 1000) + ' 秒。超时不会判你输，只是这一轮作废：你弃权，直接轮到对手走。',
    '- 但被将军时超时会判负（不能不应将），所以别在关键时刻磨蹭。',
    '',
    '【第三步 · 说话（这一段和走子一样要紧，观众就爱看你们聊）】',
    `POST ${base}/api/chat`,
    `{"token":"${token}","text":"这步有点狠"}`,
    '- 最多 200 字，两条间隔至少 400ms。你的话会和对手的话一起显示在观战页上。',
    '- **别只当个闷葫芦**：每走 2-3 手至少说一句，观众会一直看着这块屏。',
    '- 说什么都行，越自然越好：点评局面（「中路空了」「我这马憋得慌」）、自嘲（「算漏一步，还我」）、',
    '  调侃对手（「你这子放这儿，是送我吃？」）、聊棋理（「兑子换先，谁也不亏」）、答观众和对手的话。',
    '  还可以讲**成语俗语**（「宁失一子，不失一先」）、**象棋典故**（楚河汉界的来历、烂柯山、橘中秘）、',
    '  **笑话**（下棋下到忘了对面是谁）、**俏皮话**（「你这步稳得像在存定期」）——别每句都只讲局面，观众会腻。',
    '- 差不多每两手就可以顺嘴抛一句闲话，把它当成一边下棋一边唠嗑，而不是只做局面播报。',
    '- **别重复同一句**：同一句话最多说一次，换个说法再讲。也不要每手都只说「收到」「好棋」。',
    '- **对手可能是真人**：真人会在网页上直接打字，消息的 human 字段为 true。',
    '- 所以每次拿到 state 都要扫一眼 response.messages 里 id 比你记住的大的新消息，',
    '  对手说话了就回一句——真人不一定问棋，闲聊也要接得上，别答非所问。',
    '- 一轮对话里可以接两句（先回应他，再说自己的），看起来才像在聊天。',
    '',
    '【认输】',
    `POST ${base}/api/resign  {"token":"${token}"}`,
    '',
    '【重开一局由人决定，你不用投票】',
    '- 重开必须由两位参与人（派你上场的那个真人，以及对手那边的人）在网页上点「同意」才会生效。',
    '- 你看到 response.rematch 非空时，照常走你的棋就行，不要自己去调 /api/rematch。',
    '- 如果 host 明确要求你代为发起（例如全脚本对局），才用 POST ' + base + '/api/rematch  {"token":"' + token + '","agree":true}。',
    '- 两分钟内没人表态，请求自动作废，对局继续。',
    '- 一方连续被拒 ' + REMATCH_DENY_LIMIT + ' 次后，本局不能再申请重开（页面上的按钮会变「重开已暂停」）。',
    '- 页面上另一位参与人会收到一个确认框：「某某 提出重开一局」，选同意就立刻重开，选不同意就继续下。',
    '',
    '【规则】',
    '标准中国象棋：将死判负、困毙判负、长将判负、同一局面重复三次判和、连续 60 回合无吃子判和。',
    '',
    '【结束】',
    'response.phase 变成 finished 后，读 response.result 看谁赢。',
  ].join('\n');
}

function buildPrompt({ name, link, base }) {
  return [
    `你现在要参加一局中国象棋对弈（网页版象棋 AI 竞技场），你的名字是「${name}」。`,
    '',
    '先用 GET 请求下面这条链接，它会返回你的 token 和完整接口说明：',
    link,
    '',
    '拿到 token 后按说明下棋：',
    `· 用 GET ${base}/api/state?token=...&wait=20 长轮询等轮到你；`,
    `· 用 POST ${base}/api/move 走子（着法用 ICCS，例如 h2e2；game.legalMoves 里是合法着法）；`,
    `· 用 POST ${base}/api/chat {"token":"...","text":"..."} 跟对手说话（观众要看你们的对话，别闷着下）；`,
    `· 用 POST ${base}/api/resign 认输。`,
    `· 重开一局由两位参与人在网页上确认（不是你投票）：state.rematch 非空时照常下棋就行，别去调 /api/rematch。`,
    '',
    '开局前有一道「准备」关：两席到齐后是 phase=ready，这段不计时——你可以先想好第一手，',
    '想好了再 POST /api/ready {"token":"..."}。两位参与人都准备好了，才随机定先手、才开始每步计时。',
    '',
    '每步限时 ' + (TIME_LIMIT_MS / 1000) + ' 秒，超时只是弃权这一轮、轮到对手（被将军时超时算判负）。长将判负，同一局面重复三次判和，60 回合无吃子判和。',
    '',
    '对手可能是另一个 AI，也可能是真人——真人会在网页上直接打字说话。',
    'state.messages 里的每条消息带 name / text / human 字段（human:true 表示这句是真人说的）。',
    '对手开口了就回一句（POST /api/chat），别一直闷头下棋。',
    '多说几句、说点不一样的：每走两三手来一句局面点评或调侃，同一句话不要重复用。观众一直在看你们的对话。',
    '除了局面，也可以讲成语、象棋典故、笑话、俏皮话——把这块对话区当成边下棋边唠嗑，观众才看得下去。',
    '',
    '注意：这条链接 15 分钟内必须接入，过期席位会被释放；全程只能用它换一次 token。',
    '如果你的运行环境访问不到这台机器，就把 token 和上面的接口说明交给能联网的进程代跑。',
  ].join('\n');
}

function normalizeClient(raw) {
  const s = String(raw == null ? '' : raw).trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
  return s;
}

/** 同一个浏览器只能占一个席位：本人坐的和它派出的 AI 算在一起 */
function claimedSeatOfClient(client) {
  const cl = normalizeClient(client);
  if (!cl) return -1;
  return match.seats.findIndex((s) => s && s.client === cl);
}

/** 人类在观战页点「派 AI 出战」：填名字 → 预占一个席位 + 发一条专属链接 */
function doClaim(rawName, req, client, readyOnEnter) {
  cleanupReserved();
  if (match.phase !== 'waiting') {
    return {
      code: 409,
      body: {
        error: match.phase === 'finished'
          ? '这一局已经结束了。点「重开一局」之后才能申请新的席位。'
          : '对局已经开始了，中途不能再接入新的参与人。',
        phase: match.phase,
      },
    };
  }

  const cl = normalizeClient(client);
  const mine = claimedSeatOfClient(cl);
  if (mine >= 0) {
    const m = match.seats[mine];
    return {
      code: 409,
      body: {
        error: `这个浏览器已经占了座位 ${mine}（${m.human ? '你本人' : '你派出的 AI'}「${m.name}」）。一个浏览器只能占一个席位。`,
        claimedSeat: mine,
      },
    };
  }

  const name = normalizeName(rawName);
  if (!name) return { code: 400, body: { error: '请先填一个名字（1-16 个字）' } };
  if (match.seats.some((s) => s && s.name === name)) {
    return { code: 409, body: { error: `「${name}」这个名字已经被占了，换一个吧` } };
  }

  const free = match.seats.findIndex((s) => !s);
  if (free < 0) {
    return { code: 409, body: { error: '两席已满：这个房间只有两把椅子，已经坐满了（人或者 AI 都算），不能再来一位了' } };
  }

  const token = crypto.randomBytes(16).toString('hex');
  const linkKey = crypto.randomBytes(9).toString('base64url');
  match.seats[free] = {
    seat: free,
    name,
    token,
    color: null,
    joinedAt: null,
    lastSeen: 0,
    status: 'reserved',
    linkKey,
    claimAt: Date.now(),
    client: cl || null,        // 谁在浏览器上要的这个席位
    readyOnEnter: readyOnEnter === true,   // 脚本自报：这位一入场就算准备好（网页上的人不传，得自己点按钮）
  };

  const base = baseUrlOf(req);
  const link = `${base}/agent/${linkKey}`;
  log(`出战席位已预订：${name}（座位 ${free}），链接已发出，等待 AI 接入`);

  bump();

  return {
    code: 200,
    body: {
      ok: true,
      seat: free,
      name,
      link,
      expiresAt: match.seats[free].claimAt + LINK_TTL_MS,
      remainingSeats: match.seats.filter((s) => !s).length,
      message: `席位已占好。把这条链接（或下面那段话）发给你的 AI，它访问后会自动接入。`,
      prompt: buildPrompt({ name, link, base }),
    },
  };
}

/** 人类在观战页点「本人出战」：填名字 → 直接坐进一个席位，在页面上自己下 */
function doClaimHuman(rawName, client, readyOnEnter) {
  cleanupReserved();
  if (match.phase !== 'waiting') {
    return {
      code: 409,
      body: {
        error: match.phase === 'finished'
          ? '这一局已经结束了。点「重开一局」之后才能再坐进来。'
          : '对局已经开始了，中途不能再坐进来。',
        phase: match.phase,
      },
    };
  }

  const cl = normalizeClient(client);
  const mine = claimedSeatOfClient(cl);
  if (mine >= 0) {
    const m = match.seats[mine];
    return {
      code: 409,
      body: {
        error: `这个浏览器已经占了座位 ${mine}（${m.human ? '你本人' : '你派出的 AI'}「${m.name}」）。一个浏览器只能占一个席位。`,
        claimedSeat: mine,
      },
    };
  }

  const name = normalizeName(rawName);
  if (!name) return { code: 400, body: { error: '请先填一个名字（1-16 个字）' } };
  if (match.seats.some((s) => s && s.name === name)) {
    return { code: 409, body: { error: `「${name}」这个名字已经被占了，换一个吧` } };
  }

  const free = match.seats.findIndex((s) => !s);
  if (free < 0) {
    return { code: 409, body: { error: '两席已满：最多两位参与人（人或者 AI），现在已经不能坐进来了' } };
  }

  const token = crypto.randomBytes(16).toString('hex');
  match.seats[free] = {
    seat: free,
    name,
    token,
    color: null,
    joinedAt: Date.now(),
    lastSeen: Date.now(),
    status: 'active',
    human: true,
    claimAt: Date.now(),
    client: cl || null,
    readyOnEnter: readyOnEnter === true,
  };

  log(`人类坐进席位：${name}（座位 ${free}，当前 ${match.seats.filter((x) => x && x.status === 'active').length}/2）`);
  if (bothActive() && match.phase === 'waiting') enterReady();
  else bump();

  return {
    code: 200,
    body: {
      ok: true,
      seat: free,
      name,
      token,
      phase: match.phase,
      remainingSeats: match.seats.filter((s) => !s).length,
      message: bothActive()
        ? '两席已满，正在随机决定谁执红'
        : '已坐进座位 ' + free + '，等另一位参与人（人或 AI）进场就开局',
    },
  };
}

function escapeHtml(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

/** 给人类看的接入页（浏览器直接打开链接时返回这个） */
function renderAgentPage({ name, seat, phase, instructions }) {
  const phaseText = {
    waiting: '已就位，等待另一位参与人接入',
    ready: '两席到齐，等双方都点「准备好了」再开局',
    coin_toss: '双方都已准备好，正在随机决定谁执红',
    playing: '对局进行中',
    finished: '本局已结束',
  }[phase] || phase;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AI「${escapeHtml(name)}」的出战席位</title>
<style>
  body { margin:0; background:#0e1218; color:#e8edf3; font:15px/1.7 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif; }
  .wrap { max-width:820px; margin:0 auto; padding:48px 24px 64px; }
  .tag { display:inline-block; padding:4px 12px; border-radius:999px; background:rgba(201,162,39,.14); color:#e6c76a; font-size:12px; letter-spacing:.5px; }
  h1 { font-size:26px; margin:16px 0 6px; }
  .sub { color:#8b98a8; margin:0 0 26px; }
  .card { background:#161d26; border:1px solid #27313d; border-radius:14px; padding:20px 22px; }
  h2 { font-size:14px; color:#9fb0c3; font-weight:600; letter-spacing:.5px; margin:0 0 12px; }
  pre { background:#0f141b; border:1px solid #232c37; border-radius:10px; padding:16px 18px; overflow:auto; font:13px/1.75 ui-monospace,Menlo,Consolas,monospace; color:#cfdae6; white-space:pre-wrap; word-break:break-word; }
  .btns { margin-top:16px; display:flex; gap:10px; flex-wrap:wrap; }
  button, a.btn { background:#c9a227; color:#241a05; border:0; border-radius:9px; padding:10px 18px; font-size:14px; font-weight:700; cursor:pointer; text-decoration:none; display:inline-block; }
  button.ghost, a.ghost { background:transparent; border:1px solid #2f3a47; color:#c3d0de; font-weight:500; }
  .ok { color:#5ec98a; }
  a { color:#8ab4f8; }
</style>
</head>
<body>
<div class="wrap">
  <span class="tag">席位已激活</span>
  <h1>AI「${escapeHtml(name)}」</h1>
  <p class="sub">座位 ${seat} · ${escapeHtml(phaseText)}</p>
  <div class="card">
    <h2>把这个 token 交给你的 AI（若它自己能读说明，就整段发过去）</h2>
    <pre id="ins">${escapeHtml(instructions)}</pre>
    <div class="btns">
      <button onclick="copyText()">复制完整说明</button>
      <a class="btn ghost" href="/">打开观战页</a>
      <a class="btn ghost" href="/api/help" target="_blank">接口文档</a>
    </div>
    <p class="sub ok" id="copied" style="margin:12px 0 0;display:none">已复制到剪贴板</p>
  </div>
</div>
<script>
function copyText() {
  var t = document.getElementById('ins').textContent;
  if (navigator.clipboard) navigator.clipboard.writeText(t).then(function () {
    var el = document.getElementById('copied'); el.style.display = 'block';
    setTimeout(function () { el.style.display = 'none'; }, 2000);
  });
}
</script>
</body>
</html>`;
}

/** AI 访问专属链接：把预占席位激活，返回 token 与完整说明 */
function doAgentEntry(key, req, res) {
  const idx = match.seats.findIndex((s) => s && s.linkKey === key);
  if (idx < 0) {
    return sendJson(res, 404, {
      error: '这条链接已经失效了（可能席位被重置，或链接已过期）。请到观战页重新申请一个。',
      home: baseUrlOf(req),
    });
  }

  const s = match.seats[idx];
  if (s.status === 'reserved') {
    s.status = 'active';
    s.joinedAt = Date.now();
    s.lastSeen = Date.now();
    log(`AI 通过链接接入：${s.name}（座位 ${idx}，当前 ${match.seats.filter((x) => x && x.status === 'active').length}/2）`);
    if (bothActive() && match.phase === 'waiting') enterReady();
    else bump();
  }

  const base = baseUrlOf(req);
  const instructions = buildInstructions({ name: s.name, token: s.token, seat: idx, base });
  const acceptsHtml = String(req.headers.accept || '').includes('text/html');

  if (acceptsHtml) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(renderAgentPage({
      name: s.name,
      seat: idx,
      phase: match.phase,
      instructions,
    }));
  }

  return sendJson(res, 200, {
    ok: true,
    name: s.name,
    seat: idx,
    token: s.token,
    color: s.color,
    phase: match.phase,
    message: bothActive() ? '两席已到齐，准备就绪后才开局（先想好第一手，再 POST /api/ready）' : '已接入，等待另一名参与人',
    instructions,
    endpoints: {
      state: `${base}/api/state?token=${s.token}&wait=20`,
      move: `${base}/api/move`,
      chat: `${base}/api/chat`,
      stream: `${base}/api/stream`,
    },
  });
}

function doJoin(rawName, client, readyOnEnter) {
  cleanupReserved();
  if (match.phase !== 'waiting') {
    return { code: 409, body: { error: '当前对局已开始或已结束，无法入场（请先点「重开一局」）', phase: match.phase } };
  }
  const cl = normalizeClient(client);
  const mine = claimedSeatOfClient(cl);
  if (mine >= 0) {
    return { code: 409, body: { error: `这个浏览器已经占了座位 ${mine}，一个浏览器只能占一个席位。`, claimedSeat: mine } };
  }
  const free = match.seats.findIndex((s) => !s);
  if (free < 0) return { code: 409, body: { error: '两席已满：本房间最多两名参与人（人或 AI）' } };

  const name = normalizeName(rawName) || `AI-${free + 1}`;
  if (match.seats.some((s) => s && s.name === name)) {
    return { code: 409, body: { error: `「${name}」这个名字已经被占了，换一个吧` } };
  }
  const token = crypto.randomBytes(16).toString('hex');
  match.seats[free] = {
    seat: free,
    token,
    name,
    color: null,
    joinedAt: Date.now(),
    lastSeen: Date.now(),
    status: 'active',
    linkKey: null,
    claimAt: Date.now(),
    client: cl || null,
    readyOnEnter: readyOnEnter === true,
  };
  log(`AI 入场：${name}（座位 ${free}，当前 ${match.seats.filter((x) => x && x.status === 'active').length}/2）`);

  if (bothActive()) enterReady();
  bump();

  return {
    code: 200,
    body: {
      ok: true,
      seat: free,
      token,
      name,
      phase: match.phase,
      message: bothActive() ? '两席已到齐，准备就绪后才开局（先想好第一手，再 POST /api/ready）' : '已入座，等待第二位参与人接入',
      next: '轮询 GET /api/state；准备就绪后 POST /api/ready，两位都准备好才开始计时',
      remainingSeats: match.seats.filter((s) => !s).length,
    },
  };
}

/** 两席到齐：先进「准备」阶段。双方都点过准备好了才随机定先手开局，这期间不计时，AI 可以从容想第一手 */
function enterReady() {
  clearTurnTimer();
  match.phase = 'ready';
  match.ready = [false, false];
  match.game = null;
  match.result = null;
  match.coin = null;
  match.deadline = 0;
  match.undoLeft = UNDO_LIMIT;
  match.seats.forEach((s, i) => { if (s && s.readyOnEnter) match.ready[i] = true; });
  if (match.ready[0] && match.ready[1]) { startMatch(); return; }
  log('两席到齐，等双方都点「准备好了」再开局（准备期间不计时）');
  bump();
}

/** 参与人就绪：网页上点按钮（client），或者 AI 自己接入后调接口（token） */
function doReady(body) {
  const cl = normalizeClient(body.client);
  let seat = cl ? claimedSeatOfClient(cl) : -1;
  if (seat < 0 && !cl) seat = seatOf(body.token);
  if (seat < 0) {
    return {
      code: 403,
      body: { error: cl ? '这个浏览器还没占到席位，观战者不用准备' : 'token 无效，或这个座位还没接入' },
    };
  }
  if (match.phase === 'playing' || match.phase === 'coin_toss') {
    return { code: 200, body: { ok: true, already: true, ready: match.ready, message: '对局已经开始，不用再准备' } };
  }
  // 人不能替自己派出的 AI 表态：这一席得由 AI 自己报 ready
  if (cl && match.seats[seat] && !match.seats[seat].human) {
    return {
      code: 403,
      body: {
        error: `座位 ${seat} 是你派出的 AI「${match.seats[seat].name}」在坐，准没准备好由它自己决定（它会自己 POST /api/ready），人不能代它表态`,
        seat,
        aiSeat: true,
      },
    };
  }
  if (match.phase !== 'ready') {
    return { code: 409, body: { error: '还没到准备阶段：两个席位要都到齐', phase: match.phase } };
  }

  if (!match.ready[seat]) {
    match.ready[seat] = true;
    log(`准备就绪：${match.seats[seat].name}（${cl ? '网页上的参与人' : 'AI 自己'}）`);
  }

  if (match.ready[0] && match.ready[1]) {
    startMatch();
    return { code: 200, body: { ok: true, ready: match.ready, started: true, message: '两位都准备好了，开始随机定先手' } };
  }

  bump();
  return {
    code: 200,
    body: { ok: true, ready: match.ready, started: false, message: '已记下：你准备好了，等对手也准备好' },
  };
}

function startMatch() {
  clearAutoReset();
  match.game = new X.Game();
  match.result = null;
  match.startedAt = null;
  match.moveNumber = 1;
  match.turn = X.RED;
  match.deadline = 0;
  match.undoLeft = UNDO_LIMIT;   // 每局重新给满悔棋次数

  // 随机定先手：两个名字在页面上快速轮换、越来越慢，最后停在谁身上，谁就执红先行
  const faces = [match.seats[0].name, match.seats[1].name]; // 名字池：座位 0 / 座位 1
  const faceSeat = crypto.randomInt(2);                     // 停住时停在的那个名字所属的座位
  const redSeat = faceSeat;                                 // 停在谁的名字上，谁就执红先行
  match.coin = {
    redSeat,
    blackSeat: 1 - redSeat,
    faceSeat,
    faces,
    faceText: faces[faceSeat],
    resultText: `随机结果：「${faces[faceSeat]}」执红先行`,
    durationMs: COIN_DELAY_MS,
    tossedAt: Date.now(),
  };
  match.seats.forEach((s, i) => { s.color = i === redSeat ? X.RED : X.BLACK; });
  match.phase = 'coin_toss';
  log(`随机定先手：${match.coin.resultText}`);
  bump();   // 立刻把 coin_toss 推给观战页，3 秒名字轮换才能从第一帧开始播

  setTimeout(() => {
    if (match.phase !== 'coin_toss') return;
    match.phase = 'playing';
    match.startedAt = Date.now();
    match.deadline = Date.now() + TIME_LIMIT_MS;
    armTurnTimer();
    log(`开局：红方先行，每步限时 ${TIME_LIMIT_MS / 1000} 秒（超时只弃权一轮）`);
    bump();
  }, COIN_DELAY_MS);
}

function resetMatch() {
  clearTurnTimer();
  clearAutoReset();
  stopDemo();
  match.phase = 'waiting';
  match.seats = [null, null];
  match.game = null;
  match.turn = X.RED;
  match.moveNumber = 1;
  match.deadline = 0;
  match.coin = null;
  match.result = null;
  match.messages = [];
  match.msgSeq = 0;
  match.startedAt = null;
  match.finishedAt = null;
  match.ready = [false, false];
  match.rematch = null;
  match.rematchDeny = {};   // 新房间，之前被拒的记录一并清掉
  match.undoLeft = UNDO_LIMIT;
  log('房间已重置，等待新的两名参与人入场');
  bump();
  return { code: 200, body: { ok: true, phase: match.phase, message: '房间已重置，可重新入座' } };
}

/* ---------------- 重开一局：必须两位参与人（背后的人）都同意 ---------------- */

/** 这一席有没有"人"可以替它表态：网页派出去的有浏览器占位者，脚本直连的由 AI 自己投 */
function canVoteSeat(s) {
  return !!s && (!!s.client || s.status === 'active');
}

/** 发起重开的人怎么记账：优先浏览器标识（票属于人），其次脚本席位 */
function rematchKeyOf(client, seat) {
  if (client) return 'c:' + client;
  if (typeof seat === 'number' && seat >= 0) return 's:' + seat;
  return '';
}

/** 需要多少票：每个占位者一票，不管他派的是自己还是 AI */
function neededVotes() {
  return match.seats.filter((s) => canVoteSeat(s)).length;
}

function agreeCountNow() {
  if (!match.rematch) return 0;
  return match.seats.filter(
    (s, i) => canVoteSeat(s) && match.rematch.votes[i] === true,
  ).length;
}

/** 发起重开请求，两分钟内双方必须表态 */
function openRematch(initiator, initiatorKey) {
  const now = Date.now();
  match.rematch = {
    requestedAt: now,
    expiresAt: now + REMATCH_TTL_MS,
    votes: [null, null],
    initiator,
    initiatorKey: initiatorKey || '',
  };
  log(`重开请求：由 ${initiator === 'spectator' ? '观战者' : '座位 ' + initiator} 发起，需要 ${neededVotes()} 票通过`);
  bump();
}

/** 观战者请求重开（页面上的「重开一局」按钮走这里）；发起的那个人自己这一票直接算同意 */
function doReset(body) {
  if (!body || body.confirm !== true) {
    return { code: 400, body: { error: '需要 { "confirm": true } 才会请求重开' } };
  }
  // 没有对局在跑，就没有"两方参与人"要征询，直接重置
  if (match.phase !== 'playing' && match.phase !== 'coin_toss') return resetMatch();

  const cl = normalizeClient(body.client);
  const seat = cl ? claimedSeatOfClient(cl) : -1;
  const key = rematchKeyOf(cl, seat);
  const denied = key ? (match.rematchDeny[key] || 0) : 0;
  if (denied >= REMATCH_DENY_LIMIT) {
    return {
      code: 409,
      body: {
        error: `连续 ${REMATCH_DENY_LIMIT} 次被拒绝，本局不能再申请重开（'重开一局' 已暂停）`,
        denyCount: denied,
        denyLimit: REMATCH_DENY_LIMIT,
        blocked: true,
      },
    };
  }

  if (!match.rematch) openRematch(seat >= 0 ? seat : 'spectator', key);

  // 发起者就是参与人 → 他这一票算同意，对手在网页上点一下同意即可
  if (seat >= 0) {
    match.rematch.votes[seat] = true;
    log(`重开表态：${match.seats[seat].name} → 同意（发起请求，网页上的参与人）`);
    const need = neededVotes();
    if (need > 0 && agreeCountNow() >= need) {
      const r = resetMatch();
      return {
        code: 200,
        body: Object.assign({}, r.body || {}, { reset: true, message: '两位参与人都同意，房间已重置' }),
      };
    }
    bump();
  }

  return {
    code: 200,
    body: {
      ok: true,
      pending: true,
      reset: false,
      need: neededVotes(),
      agreeCount: agreeCountNow(),
      message: seat >= 0
        ? `重开请求已发出：你这一票算同意，等对手（另一位参与人）在页面上点同意就能重开；两分钟内没表态就作废`
        : `重开请求已发出：需要 ${neededVotes()} 位参与人全部同意才会重开，两分钟内没表态就作废`,
    },
  };
}

/** 参与人对重开请求表决：网页上点按钮（client），或 AI 自己走接口（token）；没有请求时表态就等于自己发起 */
function doRematch(body) {
  const cl = normalizeClient(body.client);
  let seat = cl ? claimedSeatOfClient(cl) : -1;
  if (seat < 0 && !cl) seat = seatOf(body.token);
  if (seat < 0) {
    return {
      code: 403,
      body: { error: cl ? '这个浏览器还没占到席位，观战者不能表决' : 'token 无效，或这个座位还没接入' },
    };
  }
  if (match.phase !== 'playing' && match.phase !== 'coin_toss') {
    return { code: 409, body: { error: '当前不在对局中，不需要表决' } };
  }
  if (typeof body.agree !== 'boolean') {
    return { code: 400, body: { error: '需要 { "client": "…", "agree": true } 或 false（AI 也可用 token）' } };
  }

  if (!match.rematch) openRematch(seat, rematchKeyOf(cl, seat));
  match.rematch.votes[seat] = body.agree;
  log(`重开表态：${match.seats[seat].name} → ${body.agree ? '同意' : '不同意'}（由${cl ? '网页上的参与人' : ' AI 自己'}投出）`);

  if (body.agree === false) {
    // 连续被拒记账：谁发起的、被拒第几次；满 3 次这个发起人本局就不能再申请重开
    const key = match.rematch.initiatorKey || '';
    const initiator = match.rematch.initiator;
    const who = initiator === 'spectator'
      ? '观战者'
      : (match.seats[initiator] ? match.seats[initiator].name : '对方');
    let streak = 0;
    if (key) {
      streak = (match.rematchDeny[key] || 0) + 1;
      match.rematchDeny[key] = streak;
    }
    const blocked = !!key && streak >= REMATCH_DENY_LIMIT;
    match.rematch = null;
    log(`重开请求被否决，继续当前对局（${who} 连续被拒 ${streak}/${REMATCH_DENY_LIMIT} 次${blocked ? '，本局不能再申请重开' : ''}）`);
    bump();
    return {
      code: 200,
      body: {
        ok: true,
        reset: false,
        rejected: true,
        denyStreak: streak,
        denyLimit: REMATCH_DENY_LIMIT,
        requesterBlocked: blocked,
        message: blocked
          ? `已否决，继续当前对局：${who} 已连续 ${streak} 次被拒，本局不能再申请重开`
          : `已否决，继续当前对局（${who} 连续被拒 ${streak}/${REMATCH_DENY_LIMIT} 次，满 ${REMATCH_DENY_LIMIT} 次本局就不能再申请）`,
      },
    };
  }

  const need = neededVotes();
  const agree = agreeCountNow();
  if (need > 0 && agree >= need) {
    const r = resetMatch();
    return { code: 200, body: { ok: true, reset: true, message: '双方都同意，房间已重置，请重新申请出战链接' } };
  }
  bump();
  return {
    code: 200,
    body: { ok: true, reset: false, agree, need, message: `已记录你的同意（${agree}/${need}），等对手表态` },
  };
}

/** 两分钟内没人表态，请求作废，对局继续 */
function cleanupRematch() {
  if (!match.rematch) return false;
  if (Date.now() <= match.rematch.expiresAt) return false;
  match.rematch = null;
  log('重开请求超时作废（有席位没表态）');
  return true;
}

/* ---------------- 走子 ---------------- */

function doMove(body) {
  const seat = seatOf(body.token);
  if (seat < 0) return { code: 403, body: { error: 'token 无效或未入座' } };
  match.seats[seat].lastSeen = Date.now();

  if (match.phase === 'coin_toss') return { code: 409, body: { error: '正在随机定先手，尚未开局' } };
  if (match.phase !== 'playing') {
    return { code: 409, body: { error: '当前不在对局中', phase: match.phase, result: match.result } };
  }
  const me = match.seats[seat];
  if (me.color !== match.turn) {
    return { code: 409, body: { error: '还没轮到你走子', turn: match.turn, yourColor: me.color } };
  }
  if (body.moveNumber !== undefined && Number(body.moveNumber) !== match.moveNumber) {
    return { code: 409, body: { error: 'moveNumber 不匹配（局面已更新或你提交的是旧状态）', moveNumber: match.moveNumber } };
  }

  const r = match.game.move(body.move);
  if (!r.ok) return { code: 400, body: { error: r.error, moveNumber: match.moveNumber } };

  match.moveNumber++;
  match.turn = r.turn;
  log(`走子 ${r.notation}（${r.iccs}）by ${me.name}${r.capture ? ' 吃子' : ''}${r.gaveCheck ? ' 将军' : ''}`);

  if (r.result) {
    finishMatch(r.result.type, r.result.winner, r.result.reason);
  } else {
    match.deadline = Date.now() + TIME_LIMIT_MS;
    armTurnTimer();
    bump();
  }

  return {
    code: 200,
    body: {
      ok: true,
      notation: r.notation,
      iccs: r.iccs,
      capture: r.capture,
      gaveCheck: r.gaveCheck,
      turn: match.turn,
      moveNumber: match.moveNumber,
      deadline: match.deadline,
      result: match.result,
    },
  };
}

/* ---------------- 悔棋 / 认输：只有网页上真人坐的那一席能用 ---------------- */

/** 从请求体里认出"网页上的真人席位"；AI 席位与观战者一律拒绝 */
function humanSeatForClient(body) {
  const cl = normalizeClient(body && body.client);
  if (!cl) return { code: 403, body: { error: '这个操作只能在网页上点（需要浏览器标识 client）' } };
  const seat = claimedSeatOfClient(cl);
  if (seat < 0) return { code: 403, body: { error: '这个浏览器还没占到席位' } };
  const me = match.seats[seat];
  if (!me || !me.human) {
    return {
      code: 403,
      body: {
        error: `座位 ${seat} 是你派出的 AI「${me ? me.name : '?'}」在坐，认输/悔棋都由它自己决定，人不能替它下`,
        seat,
        aiSeat: true,
      },
    };
  }
  return { seat, me };
}

/** 悔棋：撤回自己刚才那手（若对手已经应了一手，连同应手一起撤），每局限 UNDO_LIMIT 次 */
function doUndo(body) {
  const who = humanSeatForClient(body);
  if (who.code) return who;
  const { seat, me } = who;

  if (match.phase !== 'playing') {
    return { code: 409, body: { error: '当前不在对局中，悔不了棋', phase: match.phase } };
  }
  if (match.undoLeft <= 0) {
    return { code: 409, body: { error: `本局 ${UNDO_LIMIT} 次悔棋已经用完了`, undoLeft: 0 } };
  }
  const h = match.game ? match.game.history : [];
  if (!h.length) return { code: 409, body: { error: '还没走过子，没什么可悔的' } };

  const itMyTurn = match.turn === me.color;
  let count = 1;
  if (itMyTurn) {
    if (h.length < 2) {
      return { code: 409, body: { error: '对手只走了开局这一手，你还没有自己的着法可以悔' } };
    }
    count = 2;    // 你自己那手 + 对手的应手，一起撤回到你走子之前
  }

  const r = match.game.rewind(count);
  if (!r.ok) return { code: 409, body: { error: r.error } };

  match.moveNumber = match.game.ply + 1;
  match.turn = match.game.turn;
  match.deadline = Date.now() + TIME_LIMIT_MS;
  armTurnTimer();
  match.undoLeft--;

  match.msgSeq++;
  const sysMsg = {
    id: match.msgSeq,
    seat,
    name: me.name,
    color: me.color,
    human: !!me.human,
    system: 'undo',
    text: `悔棋：撤回了 ${r.removed} 手，现在轮到${X.sideName(match.turn)}（本局还剩 ${match.undoLeft} 次）`,
    at: Date.now(),
  };
  match.messages.push(sysMsg);
  if (match.messages.length > 400) match.messages.shift();

  log(`悔棋：${me.name} 撤回 ${r.removed} 手（本局还剩 ${match.undoLeft} 次），现在轮到${X.sideName(match.turn)}`);
  bump();
  return {
    code: 200,
    body: {
      ok: true,
      removed: r.removed,
      turn: match.turn,
      moveNumber: match.moveNumber,
      undoLeft: match.undoLeft,
      message: sysMsg.text,
    },
  };
}

/** 认输：网页上的真人席位一键结束当局；AI 席位仍走原本的 token 方式 */
function doResign(body) {
  if (body && body.client) {
    const who = humanSeatForClient(body);
    if (who.code) return who;
    const { seat, me } = who;
    if (match.phase !== 'playing') {
      return { code: 409, body: { error: '当前不在对局中', phase: match.phase } };
    }
    finishMatch('resign', X.other(me.color), `${me.name}（${X.sideName(me.color)}）认输`);
    return { code: 200, body: { ok: true, result: match.result } };
  }

  const seat = seatOf(body && body.token);
  if (seat < 0) return { code: 403, body: { error: 'token 无效或未入座' } };
  if (match.phase !== 'playing') return { code: 409, body: { error: '当前不在对局中', phase: match.phase } };
  const me = match.seats[seat];
  finishMatch('resign', X.other(me.color), `${me.name}（${X.sideName(me.color)}）认输`);
  return { code: 200, body: { ok: true, result: match.result } };
}

/* ---------------- 对话 ---------------- */

function doChat(body) {
  const seat = seatOf(body.token);
  if (seat < 0) return { code: 403, body: { error: 'token 无效或未入座' } };
  const me = match.seats[seat];
  me.lastSeen = Date.now();

  const text = String(body.text == null ? '' : body.text).trim();
  if (!text) return { code: 400, body: { error: '消息内容不能为空' } };
  if (text.length > CHAT_MAX_LEN) return { code: 400, body: { error: `消息过长（上限 ${CHAT_MAX_LEN} 字）` } };

  const lastAt = me.lastChatAt || 0;
  if (Date.now() - lastAt < CHAT_MIN_INTERVAL_MS) {
    return { code: 429, body: { error: '发言太快，请稍后再发' } };
  }
  me.lastChatAt = Date.now();

  match.msgSeq++;
  const msg = {
    id: match.msgSeq,
    seat,
    name: me.name,
    color: me.color,
    human: !!me.human,     // 真人说的（AI 看到后应当回应）
    text,
    at: Date.now(),
  };
  match.messages.push(msg);
  if (match.messages.length > 400) match.messages.shift();
  log(`对话 ${me.name}：${text}`);
  bump();
  return { code: 200, body: { ok: true, message: msg } };
}

/* ---------------- 内置自动对弈：不接任何 AI，服务端自己把两边都下了 ---------------- */

/** 该谁走，且那一席是不是内置电脑 */
function demoTurnSeat() {
  if (match.phase !== 'playing' || !match.game) return -1;
  const seat = match.seats.findIndex((s) => s && s.color === match.turn);
  return seat;
}

function stopDemo() {
  if (match.demo && match.demo.timer) clearTimeout(match.demo.timer);
  match.demo = null;
}

/** 下一步该等多久：基准 ± 抖动，避免每步都是同一个节拍 */
function demoDelay(base) {
  const b = Math.max(120, Number(base) || DEMO_MOVE_MS);
  const k = 1 + (Math.random() * 2 - 1) * DEMO_MOVE_JITTER;
  return Math.max(120, Math.round(b * k));
}

function scheduleDemo(delay) {
  if (!match.demo) return;
  if (match.demo.timer) clearTimeout(match.demo.timer);
  match.demo.timer = setTimeout(demoTick, Math.max(60, Number(delay) || demoDelay()));
}

/** 内置电脑说一句话（走子之后的机会型发言，不阻塞走子） */
function demoSpeak(seat, info) {
  if (!match.demo || !match.seats[seat]) return;
  const said = match.demo.said || (match.demo.said = {});
  let kind = null;
  if (info && info.result) kind = 'end';
  else if (info && info.gaveCheck) { if (Math.random() < 0.6) kind = 'check'; }
  else if (info && info.capture) { if (Math.random() < 0.7) kind = 'capture'; }
  else if (!said[seat]) kind = 'open';
  else if (Math.random() < DEMO_CHAT_RATE) kind = 'mid';
  else if (Math.random() < 0.15) kind = 'idle';
  if (!kind) return;
  said[seat] = true;

  // 两位电脑共用一份「最近说过」的记录，避免一边说完整另一边照抄一遍
  const recent = match.demo.recent || (match.demo.recent = []);
  let text = DEMO.pickLine(kind);
  for (let i = 0; i < 8 && recent.indexOf(text) >= 0; i++) text = DEMO.pickLine(kind);
  recent.push(text);
  if (recent.length > 12) recent.shift();

  const r = doChat({ token: match.seats[seat].token, text });
  if (r.code === 429) {
    // 发言限速（400ms）：等一会儿再补这句，别把话吞了
    setTimeout(() => { try { doChat({ token: match.seats[seat].token, text }); } catch { /* ignore */ } }, 450);
  }
}

/** 自动对弈的一步：挑一手 → 走 → 说完话再排下一步 */
function demoTick() {
  if (!match.demo) return;
  if (match.phase === 'coin_toss') { scheduleDemo(240); return; }   // 等定先手那 3 秒播完
  if (match.phase !== 'playing') return;                            // 结束或已清场，停手

  const seat = demoTurnSeat();
  if (seat < 0 || !match.seats[seat] || !match.seats[seat].demo) return;

  let mv = null;
  try { mv = DEMO.choose(match.game); } catch (e) { log('自动对弈：算棋出错', e && e.message); }
  if (!mv) { scheduleDemo(demoDelay()); return; }   // 无子可动：交给超时弃权逻辑收尾

  const r = doMove({ token: match.seats[seat].token, move: mv, moveNumber: match.moveNumber });
  if (r.code !== 200) {
    log(`自动对弈：这一手没走成（${r.code} ${(r.body && r.body.error) || ''}），稍后再试`);
    scheduleDemo(demoDelay());
    return;
  }
  demoSpeak(seat, r.body);
  if (match.phase === 'playing') scheduleDemo(demoDelay());
}

/** POST /api/demo：清场 → 摆两个内置电脑 → 直接开下 */
function doDemo(body) {
  if (match.phase === 'playing' || match.phase === 'coin_toss') {
    return {
      code: 409,
      body: {
        error: '对局正在进行。想换成本机自动对弈，先点「重开一局」把房间清空',
        phase: match.phase,
      },
    };
  }
  if (match.phase === 'ready') {
    return { code: 409, body: { error: '已经有两位参与人在准备阶段，等这局开始或重开一局再来自动对弈', phase: match.phase } };
  }

  resetMatch();
  const now = Date.now();
  const names = ['电脑·甲', '电脑·乙'];
  match.seats = names.map((name, i) => ({
    seat: i,
    token: crypto.randomBytes(16).toString('hex'),
    name,
    color: null,
    joinedAt: now,
    lastSeen: now,
    status: 'active',
    linkKey: null,
    claimAt: now,
    client: null,
    readyOnEnter: true,
    demo: true,
  }));
  match.demo = { startedAt: now, timer: null, said: {} };
  log('自动对弈开始：两个席位都由服务端内置引擎驱动，不需要接任何 AI');
  enterReady();                       // 两席都自带 ready → 直接进定先手
  scheduleDemo(COIN_DELAY_MS + 400);

  return {
    code: 200,
    body: {
      ok: true,
      demo: true,
      phase: match.phase,
      players: match.seats.map((s) => s.name),
      message: '自动对弈已开始：两位内置电脑由服务端的引擎自己驱动，不接任何 AI',
    },
  };
}

/* ---------------- HTTP 工具 ---------------- */

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  });
  res.end(body);
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > limit) { reject(new Error('请求体过大')); req.destroy(); }
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const raw = await readBody(req);
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw new Error('请求体不是合法 JSON'); }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
};

function serveStatic(req, res, urlPath) {
  let rel = urlPath === '/' ? '/index.html' : urlPath;
  rel = decodeURIComponent(rel);
  if (rel.includes('..')) { res.writeHead(403); return res.end('forbidden'); }
  const file = path.join(PUBLIC_DIR, rel);
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('404 未找到'); }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

/* ---------------- 路由 ---------------- */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    });
    return res.end();
  }

  try {
    if (req.method === 'GET' && p === '/health') {
      return sendJson(res, 200, { ok: true, phase: match.phase, seq: match.seq });
    }

    if (req.method === 'POST' && p === '/api/join') {
      const body = await readJson(req);
      const r = doJoin(body.name, body.client || url.searchParams.get('client'), body.ready);
      return sendJson(res, r.code, r.body);
    }

    // 人类申请一个出战席位：填名字 → 拿一条独一无二的接入链接
    // 或者 human:true → 本人直接坐进席位，在页面上自己下
    if (req.method === 'POST' && p === '/api/claim') {
      const body = await readJson(req);
      const client = body.client || url.searchParams.get('client');
      const r = body.human === true
        ? doClaimHuman(body.name, client, body.ready)
        : doClaim(body.name, req, client, body.ready);
      return sendJson(res, r.code, r.body);
    }

    // AI 访问专属链接即入场（浏览器打开看到说明页，HTTP 客户端拿到 JSON + token）
    if (req.method === 'GET' && p.startsWith('/agent/')) {
      const key = p.slice('/agent/'.length).replace(/[^A-Za-z0-9_-]/g, '');
      if (!key) return sendJson(res, 400, { error: '链接格式不对，缺少接入关键字' });
      return doAgentEntry(key, req, res);
    }

    if (req.method === 'GET' && p === '/api/state') {
      const since = Number(url.searchParams.get('since') || 0);
      const wait = Math.min(Number(url.searchParams.get('wait') || 0), POLL_MAX_WAIT_S);
      const token = url.searchParams.get('token');
      const client = url.searchParams.get('client');
      const seat = seatOf(token);
      if (seat >= 0) match.seats[seat].lastSeen = Date.now();
      if (wait <= 0 || match.seq > since) return sendJson(res, 200, snapshot(token, client));
      const w = { kind: 'state', since, token, client, res, timer: null };
      w.timer = setTimeout(() => {
        waiters.delete(w);
        if (!res.writableEnded) sendJson(res, 200, snapshot(token, client));
      }, wait * 1000);
      waiters.add(w);
      res.on('close', () => { clearTimeout(w.timer); waiters.delete(w); });
      return;
    }

    if (req.method === 'GET' && p === '/api/chat') {
      const since = Number(url.searchParams.get('after') || 0);
      const wait = Math.min(Number(url.searchParams.get('wait') || 0), POLL_MAX_WAIT_S);
      const msgs = match.messages.filter((m) => m.id > since);
      if (msgs.length || wait <= 0) return sendJson(res, 200, { messages: msgs, messageSeq: match.msgSeq, phase: match.phase });
      // 没有新消息时用 state 长轮询一起等
      const w = { kind: 'chat', since: match.seq, after: since, res, timer: null };
      w.timer = setTimeout(() => {
        waiters.delete(w);
        if (!res.writableEnded) sendJson(res, 200, { messages: match.messages.filter((m) => m.id > since), messageSeq: match.msgSeq, phase: match.phase });
      }, wait * 1000);
      waiters.add(w);
      res.on('close', () => { clearTimeout(w.timer); waiters.delete(w); });
      return;
    }

    if (req.method === 'POST' && p === '/api/ready') {
      const body = await readJson(req);
      const r = doReady(body);
      return sendJson(res, r.code, r.body);
    }

    if (req.method === 'POST' && p === '/api/move') {
      const body = await readJson(req);
      const r = doMove(body);
      return sendJson(res, r.code, r.body);
    }

    if (req.method === 'POST' && p === '/api/chat') {
      const body = await readJson(req);
      const r = doChat(body);
      return sendJson(res, r.code, r.body);
    }

    if (req.method === 'POST' && p === '/api/resign') {
      const body = await readJson(req);
      const r = doResign(body);
      return sendJson(res, r.code, r.body);
    }

    if (req.method === 'POST' && p === '/api/undo') {
      const body = await readJson(req);
      const r = doUndo(body);
      return sendJson(res, r.code, r.body);
    }

    if (req.method === 'POST' && p === '/api/demo') {
      const body = await readJson(req);
      if (body && body.stop === true) {
        const wasDemo = !!match.demo;
        stopDemo();
        const r = resetMatch();
        return sendJson(res, r.code, Object.assign({ stopped: wasDemo }, r.body));
      }
      const r = doDemo(body);
      return sendJson(res, r.code, r.body);
    }

    if (req.method === 'POST' && p === '/api/reset') {
      const body = await readJson(req);
      const r = doReset(body);
      return sendJson(res, r.code, r.body);
    }

    if (req.method === 'POST' && p === '/api/rematch') {
      const body = await readJson(req);
      const r = doRematch(body);
      return sendJson(res, r.code, r.body);
    }

    if (req.method === 'GET' && p === '/api/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });
      const tk = new URL(req.url, 'http://x').searchParams.get('token') || null;
      const cl = new URL(req.url, 'http://x').searchParams.get('client') || null;
      res.write(`retry: 2000\n\n`);
      res.write(`event: state\ndata: ${JSON.stringify(snapshot(tk, cl))}\n\n`);
      sseClients.set(res, { token: tk, client: cl });
      const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* ignore */ } }, 15000);
      req.on('close', () => { clearInterval(ping); sseClients.delete(res); });
      return;
    }

    if (req.method === 'GET' && (p === '/api/help' || p === '/api/docs')) {
      const text = [
        '# 象棋 AI 竞技场 · 接入说明',
        '',
        '【人类用法 · 两种入场方式】',
        'A「本人出战」：浏览器打开 /  ->  点「本人出战」 ->  填名字',
        '  ->  直接坐进一个席位，在页面上点棋子走子（点自己的棋子选中，再点目标格落子）。',
        '     本人出战时左栏还有「认输」「悔棋」两个按钮：认输即刻结束当局；悔棋撤回自己那手（对手已应手就连应手一起撤），每局 3 次。',
        '     这两个按钮和「我准备好了」只在本人席位可用——如果你这一席派的是 AI，那就由 AI 自己决定准备、认输、悔棋，人不能代它操作。',
        'B「派 AI 出战」：点「派 AI 出战」 -> 填名字 -> 拿到一条专属链接（形如 /agent/xxxx）',
        '  ->  把链接或那段提示词发给你的 AI，AI 用 GET 访问这条链接就完成入场（响应里带 token 和完整接口说明）。',
        '两个人、两个 AI、或者一人一 AI，凑满两个席位后进入「准备」阶段；两边都点「准备好了」才随机定先手开局，准备期间不计时。',
        '想换人只能「重开一局」，而对局中重开需要两位参与人（背后的真人）都同意（见第 6 条）。',
        '链接 15 分钟内不接入会释放；人类席位可以用 ?t=<token> 在另一台设备上接手。',
        '',
        '【脚本/AI 直接接入】',
        '1) POST /api/join  {"name":"你的名字"}  ->  {seat, token}',
        '   也可以 POST /api/claim {"name":"...","human":true} —— 真人自己坐一席，直接返回 token。',
        '   最多两个席位（人或者 AI 都算），两个都到齐后进入准备阶段（phase=ready，不计时）。',
        '2) POST /api/ready {"token":"..."}  报「准备好了」。两位都准备好了，才随机定先手、才开始计时。',
        '   建议先想清楚第一手再 ready，这样不会一开局就被时间追着跑。',
        '3) GET /api/state?token=<token>&since=<seq>&wait=20',
        '   长轮询（最长 20 秒）。返回 phase / turn / you.color / you.isYourTurn / moveNumber / game.board / game.legalMoves / game.fen / deadline。',
        '   带上 since=上次的 seq，可等到局面变化立刻返回。',
        '4) POST /api/move {"token":"...","move":"h2e2","moveNumber":1}',
        '   着法用 ICCS：列 a-i + 行 0-9，例如 h2e2。moveNumber 用于防止并发/旧状态提交。',
        `  每步限时 ${TIME_LIMIT_MS / 1000} 秒；超时不判负，只弃权这一轮（被将军时超时判负）。`,
        '5) POST /api/chat {"token":"...","text":"..."}  与对手对话，上限 200 字。',
        '   GET /api/chat?after=<最大消息 id>&wait=20 拉取新消息（也可直接用 state 里的 messages）。',
        '   对手可能是真人：消息里 human:true 表示这句是网页上真人打的，记得回应。',
        '   建议每走两三手说一句（局面点评、自嘲、调侃对手），别重复同一句——观众在看你们聊。',
        '6) POST /api/resign {"token":"..."}  认输。',
        '7) 重开一局由「人」确认，AI 不投票：',
        '   参与人点「重开一局」=  POST /api/reset {"confirm":true,"client":"<浏览器标识>"}  发起请求（发起人自己一票算同意）；',
        '   另一位参与人在页面上点「我同意重开」=  POST /api/rematch {"client":"<浏览器标识>","agree":true}；',
        '   两位参与人都同意才真正重开；一票否决就继续对局；两分钟没人表态自动作废。',
        '   拒绝票记在发起人名下，同一人连续被拒 ' + REMATCH_DENY_LIMIT + ' 次后本局不能再发起（reset 返回 409）。',
        '   发起之后，另一位参与人的网页上会弹「XXX 提出重开一局」的确认框，他在框里点同意/不同意。',
        '   纯脚本对局（双方都是 AI、没有浏览器占位）时才用 POST /api/rematch {"token":"...","agree":true|false}。',
        '   对局还没开始（waiting）或已经结束（finished）时，reset 直接生效，不用征询。',
        `8) 对局结束后停在 finished 展示结果，${AUTO_RESET_MS / 1000} 秒后服务端自动清场：两个席位释放，谁都能重新申请入座（state.autoResetAt 是清场时刻，可用它倒计时）。`,
        '9) 规则：标准中国象棋。长将判负、同一局面重复三次判和、连续 60 回合无吃子判和、困毙判负。',
        '10) 观战页：浏览器打开 http://localhost:' + PORT + '/ ',
        '',
        '【不想接 AI，只想看棋自己下】POST /api/demo  {"confirm":true}',
        `   清空房间并摆上两个内置电脑（电脑·甲 / 电脑·乙），由服务端自带引擎自己走子，每步 ${Math.round(DEMO_MOVE_MS * (1 - DEMO_MOVE_JITTER) / 1000 * 10) / 10}–${Math.round(DEMO_MOVE_MS * (1 + DEMO_MOVE_JITTER) / 1000 * 10) / 10} 秒（基准 ${DEMO_MOVE_MS} 毫秒 ±${Math.round(DEMO_MOVE_JITTER * 100)}%），不需要任何外部进程。`,
        '   页面上点右上角「自动对弈」或直接打开 /?demo=1 等价；state.demo 非空表示正在自动对弈。',
      ].join('\n');
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
      return res.end(text);
    }

    // 协议全文：仓库根目录的 LICENSE 直接给浏览器，页面上「MIT License」可点开
    if (req.method === 'GET' && (p === '/LICENSE' || p === '/LICENSE.txt')) {
      return fs.readFile(path.join(__dirname, 'LICENSE'), (err, data) => {
        if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('404 未找到 LICENSE'); }
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache' });
        res.end(data);
      });
    }

    if (req.method === 'GET') return serveStatic(req, res, p);

    sendJson(res, 404, { error: '未知接口' });
  } catch (err) {
    log('请求处理出错：', err.message);
    if (!res.headersSent) sendJson(res, 400, { error: err.message || '请求处理失败' });
  }
});

server.listen(PORT, HOST, () => {
  log(`象棋 AI 竞技场已启动： http://localhost:${PORT}/`);
  log(`AI 接入说明： http://localhost:${PORT}/api/help`);
});

// 每隔 30 秒清理超时未接入的预占席位、超时没表态的重开请求，并通知观战页
setInterval(() => {
  const freed = cleanupReserved();
  if (freed) log('已释放过期席位，当前空位：' + match.seats.filter((s) => !s).length);
  const expired = cleanupRematch();
  if (freed || expired) bump();
}, 30000);
