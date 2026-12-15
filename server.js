'use strict';

/*
 * 象棋 AI 竞技场 —— 服务端
 * 两个席位（人 / AI 任意组合）通过 HTTP 接口入场对弈，人类在浏览器观战、也看双方对话。
 * 规则：标准中国象棋 + 长将判负 / 三次重复判和 / 60 回合无吃子判和 / 每步限时（默认 60 秒，超时只弃权一轮）。
 */

const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const dgram = require('node:dgram');
const path = require('node:path');
const crypto = require('node:crypto');
const X = require('./lib/xiangqi');
const DEMO = require('./lib/demo-ai');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';

/**
 * 挑一个"手机扫得动"的局域网地址。
 * 二维码是给手机扫的，而页面常常是用 localhost 打开的——localhost 编进码里手机必然打不开。
 * 优先级：LAN_IP 环境变量 → 默认路由那块网卡（UDP connect 探测，不真的发包）→ 枚举内网 IPv4。
 * 注意：机器上可能同时有热点/虚拟网卡的地址（Windows 热点固定 192.168.137.x），
 * 所以不能只按网段挑，默认路由那块网卡才是真正连在局域网上的。
 * @returns {string} 形如 192.168.1.20 的地址；一个都挑不到时返回空串
 */
function detectLanIp() {
  const forced = String(process.env.LAN_IP || '').trim();
  if (forced) return forced;

  // 1) 默认路由：UDP connect 只做本地路由查表，不会发任何数据
  try {
    const probe = dgram.createSocket('udp4');
    probe.connect(53, '223.5.5.5');
    const addr = probe.address().address;
    probe.close();
    if (addr && !addr.startsWith('127.')) return addr;
  } catch { /* 没网/被拦就往下走 */ }

  // 2) 兜底：枚举内网 IPv4，跳过明显的虚拟网卡地址
  const skip = (ip) => /^192\.168\.137\./.test(ip)      // Windows 移动热点
    || /^192\.168\.56\./.test(ip)                       // VirtualBox 默认网段
    || /^172\.1[7-9]\./.test(ip) || /^172\.2\d\./.test(ip) || /^172\.3[01]\./.test(ip);   // Docker 网桥
  const found = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const nic of nets[name] || []) {
      if (nic.family !== 'IPv4' || nic.internal) continue;
      if (!/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(nic.address)) continue;
      if (skip(nic.address)) continue;
      found.push(nic.address);
    }
  }
  return found[0] || '';
}
const LAN_IP = detectLanIp();

const TIME_LIMIT_MS = Number(process.env.TIME_LIMIT_MS || 60000);   // 每步限时；超时不判负，只弃权这一轮
const COIN_DELAY_MS = Number(process.env.COIN_DELAY_MS || 3000);   // 定先手动画时长：名字快速轮换、越来越慢，3 秒后停在执红那一方
const POLL_MAX_WAIT_S = 20;
const CHAT_MAX_LEN = 200;
const CHAT_MIN_INTERVAL_MS = 400;
// 出战链接有效期：15 分钟内 AI 未接入就自动释放席位（页面上这一席有读秒，测试里可以调小）
// 派出去的那一席等多久没人接入就释放（默认 3 分钟；页面上的读秒就是照它跑的）
const LINK_TTL_MS = Math.max(1000, Number(process.env.LINK_TTL_MS || 3 * 60 * 1000));
const NAME_MAX_LEN = 16;
const REMATCH_TTL_MS = 120 * 1000;    // 重开请求有效期：2 分钟内双方必须表态，否则作废
const REMATCH_DENY_LIMIT = Number(process.env.REMATCH_DENY_LIMIT || 3);   // 连续被拒几次后，该发起人本局不能再申请重开
const AUTO_RESET_MS = Number(process.env.AUTO_RESET_MS || 20000);   // 对局结束后停留多久，然后自动清场、席位释放，谁都能重新抢座
const UNDO_LIMIT = Number(process.env.UNDO_LIMIT || 3);   // 每局允许人类悔棋的次数（派 AI 的席位不能用）
// 内置自动对弈（常驻托管，不需要接任何 AI）：每步间隔基准，可用 DEMO_MOVE_MS 覆盖
// 实际每步在基准上下浮动 DEMO_MOVE_JITTER（默认 ±40%），默认就是 2.1–4.9 秒一步，像在想棋
const DEMO_MOVE_MS = Math.max(120, Number(process.env.DEMO_MOVE_MS || 3500));
const DEMO_MOVE_JITTER = Math.max(0, Math.min(0.9, Number(process.env.DEMO_MOVE_JITTER || 0.4)));
const DEMO_CHAT_RATE = Number(process.env.DEMO_CHAT_RATE || 0.34);   // 每步之后说话的几率

// 常驻竞技场：空着的席位永远由内置电脑补上，谁坐下就换谁上
// 内置电脑的花名（两席不重名）
const AUTO_NAMES = ['让三子', '一子定', '棋半仙', '悔棋王', '满盘红', '步步赢', '常胜将', '楚河钓叟', '九宫散人', '枰边老客', '炮镇中宫'];
// 页面上点「参与对战」时随机挑名字用的池子：花名 + 一整套江湖诨号，共 31 个
const NAME_POOL = AUTO_NAMES.concat([
  '让双马', '先手王', '不悔棋', '中宫炮', '当头将', '棋篓仙', '楚河客', '枰上翁', '九宫闲人', '残局客',
  '悔三手', '臭棋仙', '输不起', '赖棋客', '半吊子', '满盘赢', '盘盘胜', '红先胜', '老棋骨', '坐庄王',
]);
const RESTART_DELAY_MS = Number(process.env.RESTART_DELAY_MS || 5000);   // 有人坐下后「N 秒后自动重开」的读秒
const RESUME_TTL_MS = Number(process.env.RESUME_TTL_MS || 10 * 60 * 1000); // 离开后座位替他保留多久（回来直接接回，不用读秒）
const LEAVE_LOSE_MS = Number(process.env.LEAVE_LOSE_MS || 5 * 60 * 1000);   // 对局中离开超过这么久没回来：判负、棋局重开（两人都走了就判先走的那个）
const HUMAN_GRACE_MS = Number(process.env.HUMAN_GRACE_MS || 12000);        // 网页断开的宽限：这么久没连回来才把座位交给电脑
const AGENT_IDLE_MS = Number(process.env.AGENT_IDLE_MS || 75000);          // 脚本 AI 多久没动静算离开（长轮询 20 秒一次，留够余量）
const SWEEP_MS = Math.max(200, Number(process.env.SWEEP_MS || 15000));     // 巡检间隔：查谁走了、清过期预订与表决
const PUBLIC_DIR = path.join(__dirname, 'public');

/* ---------------- 对局状态（单房间） ---------------- */

const match = {
  phase: 'restarting', // restarting（读秒等开局）| coin_toss | playing | finished
  seats: [null, null], // 两席永远有人：真人 / 外部 AI（active、reserved）/ 内置电脑（auto:true）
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
  ready: [true, true], // 准备阶段已由「坐下 → 5 秒读秒」取代，这里保留给老脚本读
  rematch: null, // 重开请求：{ requestedAt, expiresAt, votes:[null|true|false, …], initiator, initiatorKey }
  rematchDeny: {}, // 每个发起人的「连续被拒次数」：{'c:<浏览器标识>' / 's:<座位>': n}
  autoResetAt: 0, // 结束后的自动清场时间点（0 = 没有在倒计时）
  undoLeft: 3,    // 本局还剩几次悔棋（只有真人席位能发起，派 AI 的席位不可用）
  restart: null,  // 有人坐下后的读秒：{ at, delayMs, seat, name, human, text }
  engine: { timer: null, said: {}, recent: [], since: 0 },   // 内置电脑的驱动状态（常驻）
};

let turnTimer = null;
let autoResetTimer = null;
let restartTimer = null;
let engineTimer = null;

const sseClients = new Map();   // res -> token（带 token 的连接能拿到 you，人类才能在页面上走子）
const waiters = new Set();

function log(...args) {
  const t = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  console.log(`[${t}]`, ...args);
}

/** 把毫秒说成人话：够 1 分钟就说分钟，否则说秒（测试里把阈值调到 1.2 秒时文案才不至于写成"0 分钟"） */
function fmtSpan(ms) {
  const n = Math.max(0, Number(ms) || 0);
  if (n >= 60000) return Math.round(n / 60000) + ' 分钟';
  return Math.max(1, Math.round(n / 1000)) + ' 秒';
}

function snapshot(token, client) {
  const g = match.game ? match.game.snapshot() : null;
  const seat = typeof token === 'string' && token ? seatOf(token) : -1;
  const cl = normalizeClient(client);
  const claimedSeat = cl ? claimedSeatOfClient(cl) : -1;   // 本人坐的 / 它派出去的 AI 预订的，都算这个浏览器的席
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
        // 预订（链接已发出、AI 还没接入）对外一律报 reserved：席位卡据此显示「待接入」，
        // 页面也据此把这席算作"已占用"（服务端本来就不让新人坐进来）
        status: s.pending ? 'reserved' : s.status,
        human: !!s.human,          // true = 真人坐在这里，直接在页面上走子
        auto: !!s.auto,            // true = 内置电脑（服务端自己驱动）
        mine: !!s.client && s.client === cl,   // 这一席是不是我这个浏览器坐的
        // 这一席的接入链接（只回给创建它的那个浏览器）：关掉窗口再回来，还能凭它把二维码和网址重新调出来
        linkKey: ((s.client && s.client === cl) || (s.pending && s.pending.client === cl))
          ? (s.linkKey || (s.pending && s.pending.linkKey) || null)
          : null,
        holding: !!(s.auto && s.resume),       // 电脑正在替某个人代坐（等他回来）
        holdingName: (s.auto && s.resume) ? (s.resume.name || '') : '',   // 代坐的是谁（席位卡上写"电脑替 XXX 下着"）
        leftAt: (s.auto && s.resume && s.resume.at) ? s.resume.at : null, // 他是什么时候离开的
        leaveLoseAt: (s.auto && s.resume && s.resume.at) ? (s.resume.at + LEAVE_LOSE_MS) : null,  // 到这个点还没回来就判负
        joinedAt: s.joinedAt,
        lastSeen: s.lastSeen,
        claimAt: s.claimAt || null,
        // 预订席的到期时刻在 pending 里（seat.claimAt 只有正式席位才有）
        expiresAt: s.pending ? (s.pending.claimAt + LINK_TTL_MS) : null,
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
    leaveLoseMs: LEAVE_LOSE_MS,      // 离开多久判负（页面拿它显示"还剩几分钟"）
    // 有人坐下后的读秒：页面据此弹「XXX 已坐下，棋局 N 秒后自动重开」
    restart: match.restart
      ? {
        at: match.restart.at,
        delayMs: match.restart.delayMs,
        leftMs: Math.max(0, match.restart.at - Date.now()),
        seat: match.restart.seat,
        name: match.restart.name,
        human: !!match.restart.human,
        text: match.restart.text,
      }
      : null,
    // 我这个浏览器 / 这个 token 有没有「电脑正在替我下」的座位（回来可以一键接回，不用读秒）
    myResume: resumeInfoFor(cl, seat >= 0 ? null : (typeof token === 'string' ? token : null)),
    autoSeats: match.seats.map((s, i) => (s && s.auto ? i : -1)).filter((i) => i >= 0),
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
    // 点「参与对战」时随机给个名字用：池子 + 一个当下没人用的建议
    namePool: NAME_POOL,
    suggestName: pickNameForSeat(claimedSeat),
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
  log(`对局结束：${reason}（${AUTO_RESET_MS / 1000} 秒后自动重开一局）`);
  armAutoReset();
  bump();
}

/** 结束后倒计时到点：不管有没有人看，都接着开下一局（席位原样保留，空位由电脑补） */
function armAutoReset() {
  // 只重挂定时器，不能碰 autoResetAt —— 清时间点是 clearAutoReset() 的活
  if (autoResetTimer) { clearTimeout(autoResetTimer); autoResetTimer = null; }
  if (match.phase !== 'finished' || !match.autoResetAt) return;
  const remain = Math.max(0, match.autoResetAt - Date.now());
  autoResetTimer = setTimeout(() => {
    autoResetTimer = null;
    if (match.phase !== 'finished' || !match.autoResetAt) return;
    if (Date.now() < match.autoResetAt - 10) { armAutoReset(); return; }
    log('上一局已展示完，自动开下一局（所有人都离座，两席交回内置电脑）');
    vacateAllSeats('上一局结束');   // 一局打完就清场：不管人、AI，都不把席位带进新的一局
    restartArena('上一局结束');
  }, remain + 25);
}

/** 清掉倒计时（清场、开新局时调用） */
function clearAutoReset() {
  if (autoResetTimer) { clearTimeout(autoResetTimer); autoResetTimer = null; }
  match.autoResetAt = 0;
}

/* ---------------- 常驻竞技场：空席位永远由内置电脑补上 ---------------- */

/** 挑一个没被另一个座位用掉的花名 */
/** 内置电脑取名字：先只在自己那套花名里挑，挑不到再从整套名字池里挑，都要避开场上已有的名字 */
function pickAutoName(except) {
  const used = [];
  for (let i = 0; i < 2; i++) {
    const s = match.seats[i];
    if (!s) continue;
    if (s.name) used.push(s.name);
    if (s.pending && s.pending.name) used.push(s.pending.name);
  }
  if (except) used.push(except);
  const freeOwn = AUTO_NAMES.filter((n) => !used.includes(n));
  const freeAll = NAME_POOL.filter((n) => !used.includes(n));
  const list = freeOwn.length ? freeOwn : (freeAll.length ? freeAll : NAME_POOL);
  return list[crypto.randomInt(list.length)];
}

/** 内置电脑坐进某一席（颜色可继承，掉线接手时不能让棋盘换边） */
function newAutoSeat(i, opts) {
  const o = opts || {};
  return {
    seat: i,
    name: o.name || pickAutoName(),
    token: crypto.randomBytes(16).toString('hex'),
    color: o.color || null,
    joinedAt: Date.now(),
    lastSeen: Date.now(),
    status: 'active',
    human: false,
    auto: true,
    client: null,
    linkKey: null,
    resume: o.resume || null,
    readyOnEnter: true,
  };
}

/** 两席都要有人：空出来的补电脑（正常不会有 null，兜底用） */
function ensureAutoSeats() {
  for (let i = 0; i < 2; i++) {
    if (!match.seats[i]) match.seats[i] = newAutoSeat(i);
  }
}

/** 「电脑正在替我下」的座位：按浏览器标识 / token 认回
 *  认回的三条路：① 记录挂在浏览器上（真人席）② 挂在 token 上（外部 AI 席）③ 记录里记着是哪个浏览器派出去的 AI
 */
function resumeSeatIndexFor(client, token, opts) {
  const now = Date.now();
  const allowManual = !!(opts && opts.allowManual);   // 主动离座的座位只在本人明确要坐回来时才还给他
  const cl = normalizeClient(client);
  const keyC = cl ? 'c:' + cl : '';
  const keyT = token ? 't:' + token : '';
  return match.seats.findIndex((s) => s && s.auto && s.resume
    && s.resume.until > now
    && ((keyC && s.resume.key === keyC)
      || (keyT && s.resume.key === keyT)
      || (cl && s.resume.client === cl))
    && (allowManual || s.resume.auto !== false));
}

function resumeInfoFor(client, token) {
  if (typeof token === 'string' && token && seatOf(token) >= 0) return null;   // 已经坐在座位上
  const i = resumeSeatIndexFor(client, token, { allowManual: true });
  if (i < 0) return null;
  const s = match.seats[i];
  return {
    seat: i,
    name: s.resume.name,
    holder: s.name,
    until: s.resume.until,
    human: !!s.resume.human,
    auto: s.resume.auto !== false,   // false = 本人主动离座，要他自己点「坐回去」
  };
}

/** 人回来了：电脑让位，身份、token、执色原样交回，棋局继续（不读秒） */
function resumeSeat(i) {
  const s = match.seats[i];
  if (!s || !s.auto || !s.resume) return { code: 409, body: { error: '这个座位没有可接回的记录' } };
  const r = s.resume;
  match.seats[i] = {
    seat: i,
    name: r.name,
    token: r.token,
    color: s.color,
    joinedAt: Date.now(),
    lastSeen: Date.now(),
    status: 'active',
    human: !!r.human,
    auto: false,
    client: r.client || null,
    linkKey: r.linkKey || null,
    resume: null,
    readyOnEnter: true,
    claimAt: Date.now(),
  };
  log(`「${r.name}」回来了，电脑「${s.name}」让位，座位 ${i} 交回（不读秒，棋局继续）`);
  // 如果正好轮到他走，先把倒计时续上
  if (match.phase === 'playing') match.deadline = Date.now() + TIME_LIMIT_MS;
  armTurnTimer();
  bump();
  return { code: 200, body: { ok: true, seat: i, name: r.name, token: r.token, color: s.color, message: `已接回座位 ${i}（${r.name}），棋局继续` } };
}

/** 某人离开：电脑顶上，替他留着座位，回来能接回去
 *  explicit=true 表示本人主动点了「离座」——这种不自动接回，得他再明确坐回来
 */
function releaseSeat(i, why, explicit) {
  const s = match.seats[i];
  if (!s || s.auto || s.status !== 'active') return false;
  const key = s.human ? (s.client ? 'c:' + s.client : '') : (s.token ? 't:' + s.token : '');
  if (!key) return false;   // 没有任何身份能认回来，就当空位处理
  const resume = {
    key,
    name: s.name,
    token: s.token,
    human: !!s.human,
    client: s.client || null,
    linkKey: s.linkKey || null,
    at: Date.now(),
    until: Date.now() + RESUME_TTL_MS,
    auto: !explicit,
  };
  match.seats[i] = newAutoSeat(i, { color: s.color, resume, name: s.name });   // 代坐期间沿用他的名字，观众才看得出"还是他在下"
  log(`「${s.name}」离开（${why}），座位 ${i} 由内置电脑代打，名字照旧保留 ${Math.round(RESUME_TTL_MS / 60000)} 分钟${explicit ? '（主动离座，需本人再坐回来）' : ''}`);
  bump();
  engineKick();
  return true;
}

/** 新人坐下的坐席分配：只找空着的电脑席；别人的预订（未过期）不抢，过期了才顶掉 */
function seatForNewcomer() {
  const now = Date.now();
  // 能坐的席：电脑席；且没有被别人预订；也不在"等他回来"的保留期里（保留期一过就让出来）
  const available = (k) => {
    const s = match.seats[k];
    if (!s || !s.auto) return false;
    if (s.pending && now - s.pending.claimAt <= LINK_TTL_MS) return false;
    if (s.resume && s.resume.until > now) return false;
    return true;
  };
  let i = [0, 1].find(available);
  if (i !== undefined) {
    if (match.seats[i].pending) log(`座位 ${i} 的预订已过期（${match.seats[i].pending.name} 一直没接入），让给新人`);
    return i;
  }
  return -1;
}

/** 读秒：「XXX 已坐下，棋局 N 秒后自动重开」，到点换上新阵容开局 */
function beginRestart(actor) {
  const a = actor || {};
  clearTurnTimer();
  clearAutoReset();
  if (engineTimer) { clearTimeout(engineTimer); engineTimer = null; }
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }

  const delay = Math.max(0, RESTART_DELAY_MS);
  const secs = Math.max(1, Math.round(delay / 1000));
  const text = a.name
    ? `「${a.name}」已坐下，棋局 ${secs} 秒后自动重开`
    : `棋局 ${secs} 秒后自动重开`;
  match.restart = { at: Date.now() + delay, delayMs: delay, seat: a.seat == null ? null : a.seat, name: a.name || '', human: !!a.human, text };
  match.phase = 'restarting';
  match.deadline = 0;
  match.rematch = null;
  match.coin = null;   // 读秒期间上一局的定先手结果已经没有意义了，别让左栏自相矛盾
  log(text);
  bump();
  restartTimer = setTimeout(launchLineup, delay + 20);
}

/** 读秒结束：补齐空位、换上新阵容、摇先手开局 */
function launchLineup() {
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
  match.restart = null;
  ensureAutoSeats();
  startMatch();
}

/**
 * 清场：人、AI、电脑全部离座，两席重新交回内置电脑（换两个新花名）。
 * 用在"一局真的打完了，要开下一局"的时候（对局结束、认输、离开判负）。
 * 注意：有人刚坐下触发的那次读秒重开**不清场**——那位刚坐下的人得留在座位上，否则刚坐就被踢了。
 */
function vacateAllSeats(why) {
  const before = [0, 1].map((i) => (match.seats[i] && match.seats[i].name) || '').filter(Boolean);
  match.seats = [newAutoSeat(0), newAutoSeat(1)];
  if (match.seats[0].name === match.seats[1].name) match.seats[1].name = pickAutoName(match.seats[0].name);
  match.ready = [true, true];
  log(`清场（${why}）：${before.length ? before.join('、') + ' 全部离座' : '本来就没人在座'}，两席交回内置电脑`);
}

/** 立刻换一局（席位原样，空位补电脑）：重开按钮、上一局结束后的自动续摊都走这里 */
function restartArena(why) {
  clearTurnTimer();
  clearAutoReset();
  if (engineTimer) { clearTimeout(engineTimer); engineTimer = null; }
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
  match.restart = null;
  ensureAutoSeats();
  match.game = null;
  match.result = null;
  match.coin = null;
  match.deadline = 0;
  match.moveNumber = 1;
  match.turn = X.RED;
  match.undoLeft = UNDO_LIMIT;
  match.rematch = null;
  match.rematchDeny = {};   // 新一局从零开始记「连续被拒」，上一局的暂停申请不带到这一局
  match.startedAt = null;
  match.finishedAt = null;
  log(`棋局重开（${why}）：${match.seats.map((s) => s.name).join(' vs ')}`);
  startMatch();
  return { code: 200, body: { ok: true, phase: match.phase, message: '棋局已重开' } };
}

/* ---------------- 内置电脑的驱动：轮到它就自己走 ---------------- */

function engineSeatTurn() {
  if (match.phase !== 'playing') return -1;
  return match.seats.findIndex((s) => s && s.color === match.turn);
}

function engineDelay(base) {
  const b = Math.max(120, Number(base) || DEMO_MOVE_MS);
  const k = 1 + (Math.random() * 2 - 1) * DEMO_MOVE_JITTER;
  return Math.max(120, Math.round(b * k));
}

function engineSchedule(delay) {
  if (engineTimer) clearTimeout(engineTimer);
  engineTimer = setTimeout(engineTick, Math.max(60, Number(delay) || engineDelay()));
}

/** 每次局面变化后叫一下：轮到内置电脑就把它的下一步排上 */
function engineKick() {
  if (match.phase !== 'playing' || match.restart) return;
  const i = engineSeatTurn();
  if (i < 0 || !match.seats[i] || !match.seats[i].auto) {
    if (engineTimer) { clearTimeout(engineTimer); engineTimer = null; }
    return;
  }
  engineSchedule(engineDelay());
}

/** 挑一句「最近没说过」的台词：本类别的池子挑空了就去别的类别借，保证不跟最近 12 句撞车 */
function engineLine(kind) {
  const recent = match.engine.recent || (match.engine.recent = []);
  const order = [kind, 'mid', 'idle', 'open', 'capture', 'check', 'end'];
  for (const k of order) {
    const pool = (DEMO.LINES && DEMO.LINES[k]) || [];
    const free = pool.filter((t) => recent.indexOf(t) < 0);
    if (free.length) {
      const text = free[Math.floor(Math.random() * free.length)];
      recent.push(text);
      if (recent.length > 12) recent.shift();
      return text;
    }
  }
  // 全部台词都在最近 12 句里（池子太小）：只能复用，但仍然往后挪一格，尽量错开
  const text = DEMO.pickLine(kind);
  recent.push(text);
  if (recent.length > 12) recent.shift();
  return text;
}

/** 内置电脑说一句话（走子之后的机会型发言，不阻塞走子） */
function engineSpeak(seat, info) {
  const s = match.seats[seat];
  if (!s || !s.auto) return;
  const said = match.engine.said || (match.engine.said = {});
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
  const text = engineLine(kind);

  const r = doChat({ token: s.token, text });
  if (r.code === 429) {
    // 发言限速（400ms）：等一会儿再补这句，别把话吞了
    setTimeout(() => { try { doChat({ token: s.token, text }); } catch { /* ignore */ } }, 450);
  }
}

/** 内置电脑走一步 */
function engineTick() {
  engineTimer = null;
  if (match.phase !== 'playing' || match.restart) return;
  const seat = engineSeatTurn();
  if (seat < 0) return;
  const s = match.seats[seat];
  if (!s || !s.auto) return;

  let mv = null;
  try { mv = DEMO.choose(match.game); } catch (e) { log('内置电脑算棋出错', e && e.message); }
  if (!mv) { engineSchedule(engineDelay()); return; }   // 无子可动：交给超时弃权逻辑收尾

  const r = doMove({ token: s.token, move: mv, moveNumber: match.moveNumber });
  if (r.code !== 200) {
    log(`内置电脑这一手没走成（${r.code} ${(r.body && r.body.error) || ''}），稍后再试`);
    engineSchedule(engineDelay());
    return;
  }
  engineSpeak(seat, r.body);
  engineKick();
}

/* ---------------- 到场检测：断了就把座位交给电脑，回来再交回 ---------------- */

/** 网页端的心跳：带 client 的请求 / SSE 连接都算「人在」 */
function touchClient(cl) {
  const c = normalizeClient(cl);
  if (!c) return;
  for (const s of match.seats) {
    if (s && !s.auto && s.client === c) s.lastSeen = Date.now();
  }
  const i = resumeSeatIndexFor(c, null);
  if (i >= 0) resumeSeat(i);   // 回来就自动接回，不用等读秒
}

function sseOnline(cl) {
  const c = normalizeClient(cl);
  if (!c) return false;
  for (const v of sseClients.values()) if (v && v.client === c) return true;
  return false;
}

/** 定期扫一遍：人和 AI 都算，走了就让电脑顶上 */
function presenceSweep() {
  let changed = false;
  for (let i = 0; i < 2; i++) {
    const s = match.seats[i];
    if (!s || s.auto || s.status !== 'active') continue;
    const idle = Date.now() - (s.lastSeen || 0);
    if (s.human) {
      if (!sseOnline(s.client) && idle > HUMAN_GRACE_MS) {
        // 超过宽限期既没 SSE 也没有请求：认定人已经走了
        if (releaseSeat(i, '网页已断开')) changed = true;
      }
    } else if (idle > AGENT_IDLE_MS) {
      if (releaseSeat(i, `${Math.round(AGENT_IDLE_MS / 1000)} 秒没有请求`)) changed = true;
    }
  }
  return changed;
}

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

/**
 * 清理两类"占着但没用"的记录：
 * ① 超时没接入的「派 AI」预订（座位本身仍由电脑在打，不影响棋局）
 * ② 过期的「代坐保留」——保留期一过，这一席就该回到普通电脑席，不能再挂着"代坐"的牌子
 * ③ 对局中离开太久没回来：判他负（两人都走了就判先走的那个），棋局照常收尾
 */
function cleanupReserved() {
  let changed = releaseExpiredPending();
  const now = Date.now();
  for (let i = 0; i < 2; i++) {
    const s = match.seats[i];
    if (s && s.auto && s.resume && s.resume.until <= now) {
      log(`座位 ${i} 的代坐保留期已过（${s.resume.name} 没回来），这一席回到普通电脑席`);
      s.resume = null;
      changed = true;
    }
  }
  if (checkLeaveForfeit()) changed = true;
  return changed;
}

/**
 * 放出「过了接入时限还没人来」的预订席位。
 * 页面上这一席有读秒（"还有 mm:ss 释放"），所以到点就得真放——单独 1 秒一次的定时器调它，
 * 不用等 SWEEP_MS 那趟 15 秒的巡检，否则读秒结束了座位还挂着。
 * @returns {boolean} 有没有真的放出
 */
function releaseExpiredPending() {
  let changed = false;
  const now = Date.now();
  for (let i = 0; i < 2; i++) {
    const s = match.seats[i];
    if (s && s.pending && now - s.pending.claimAt > LINK_TTL_MS) {
      log(`出战链接超时未接入，取消座位 ${i} 的预订（${s.pending.name}），这一席交回内置电脑`);
      s.pending = null;
      changed = true;
    }
  }
  return changed;
}

/**
 * 离开判负：对局进行中，有人（或 AI）离开超过 LEAVE_LOSE_MS（默认 5 分钟）没回来，判他输。
 * - 一个人走：他输，对手赢（对手可能已经由电脑代打，算那一方赢）
 * - 两个人都走：判"先离开的那个人"输，另一个算赢——这样棋局有个明确结论，不会无限挂着
 * @returns {boolean} 有没有真的判掉一局
 */
function checkLeaveForfeit() {
  if (match.phase !== 'playing' || !match.game) return false;
  const now = Date.now();
  let loserSeat = -1;
  let loserLeftAt = Infinity;
  for (let i = 0; i < 2; i++) {
    const s = match.seats[i];
    if (!s || !s.auto || !s.resume || !s.resume.at) continue;   // 只有"电脑代坐"的席才有离开记录
    if (now - s.resume.at < LEAVE_LOSE_MS) continue;
    if (s.resume.at < loserLeftAt) { loserLeftAt = s.resume.at; loserSeat = i; }
  }
  if (loserSeat < 0) return false;

  const loser = match.seats[loserSeat];
  const name = loser.resume.name || loser.name;
  const side = loser.color;
  const span = fmtSpan(LEAVE_LOSE_MS);
  const bothAway = match.seats.every((s) => s && s.auto && s.resume);
  const reason = bothAway
    ? `${name}（${X.sideName(side)}）是最先离开的一方，离开超过 ${span}未归，判负`
    : `${name}（${X.sideName(side)}）离开超过 ${span}未归，判负`;
  finishMatch('leave', X.other(side), reason);
  return true;
}

/** 两席都到齐（现在永远成立：空位一直有电脑补） */
function bothActive() {
  return !!(match.seats[0] && match.seats[1] && match.seats[0].status === 'active' && match.seats[1].status === 'active');
}

/* ---------------- 参赛名：同一个场子里不能出现两个一样的名字 ---------------- */

/** 场上已占用的名字（座位上的、以及还没接入的预订） */
function namesInUse(exceptSeat) {
  const out = [];
  for (let i = 0; i < 2; i++) {
    if (i === exceptSeat) continue;
    const s = match.seats[i];
    if (!s) continue;
    if (s.name) out.push(s.name);
    if (s.pending && s.pending.name) out.push(s.pending.name);
  }
  return out;
}

/** 从名字池里随机挑一个场上还没人用的；alsoAvoid 里的名字也排除（比如这一席原来那只电脑的花名）；池子挑完了就加个序号兜底 */
function pickFreeName(exceptSeat, alsoAvoid) {
  const used = namesInUse(exceptSeat);
  if (alsoAvoid) for (const n of alsoAvoid) if (n && !used.includes(n)) used.push(n);
  const free = NAME_POOL.filter((n) => !used.includes(n));
  if (free.length) return free[crypto.randomInt(free.length)];
  for (let k = 2; k < 100; k++) {
    const n = `${NAME_POOL[crypto.randomInt(NAME_POOL.length)]}${k}`;
    if (!used.includes(n)) return n;
  }
  return '棋客' + crypto.randomInt(1000);
}

/** 新来的坐进 target 席时自动取名：别的座位 + 这一席原来那只电脑的花名，都避开 */
function pickNameForSeat(target) {
  const own = target >= 0 && match.seats[target] ? match.seats[target].name : null;
  return pickFreeName(target, own ? [own] : null);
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
  // 页面常常是拿 localhost 打开的：照它拼出来的接入链接，别的机器（手机 / 另一台电脑上的 AI）
  // 一律打不开。这种情况优先换成本机的局域网地址（LAN_IP 配了才有，没配就沿用原样并靠页面上的黄字提醒）
  const hostname = String(host).replace(/:\d+$/, '').toLowerCase();
  const loopback = hostname === 'localhost' || hostname === '127.0.0.1' ||
    hostname === '::1' || hostname === '[::1]' || hostname === '0.0.0.0';
  if (loopback && LAN_IP) return `${proto}://${LAN_IP}:${PORT}`;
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
    '【这里永远有一局在下】房间常驻托管：没人坐时是两位内置电脑在下，你坐下后电脑让位、5 秒读秒重开，你就跟电脑（或另一个人）下。',
    '',
    '【第一步 · 等轮到你】',
    `GET ${base}/api/state?token=${token}&since=<上次返回的 seq>&wait=20`,
    '- 这是长轮询，最长挂 20 秒；带上 since（上次响应的 seq），局面有变化就立刻返回。',
    '- 看 response.phase：restarting（读秒，马上重开）/ coin_toss（随机定先手）/ playing / finished。',
    '- 没有「准备好了」这一步：你坐下就自动排进读秒，读秒结束就开局。',
    '- **每 15–20 秒必须摸一次这个接口**：超过 75 秒没有任何请求，服务端会认为你掉线，让内置电脑接管你的席位。',
    '- 掉线后回来：用同一个 token 再请求 /api/state，电脑立刻让位、棋子原位交回，不用重开也不用读秒。',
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
    '没有「准备」这一步了：两席到齐就自动开一局（有人刚坐下时会给 5 秒读秒，state.phase=restarting，期间走子会被拒），',
    '读秒结束进 coin_toss 定先手（3 秒，同样不能走子），然后才开始每步计时，你直接长轮询等轮到你即可。',
    '',
    '每步限时 ' + (TIME_LIMIT_MS / 1000) + ' 秒，超时只是弃权这一轮、轮到对手（被将军时超时算判负）。长将判负，同一局面重复三次判和，60 回合无吃子判和。',
    '',
    '对手可能是另一个 AI，也可能是真人——真人会在网页上直接打字说话。',
    'state.messages 里的每条消息带 name / text / human 字段（human:true 表示这句是真人说的）。',
    '对手开口了就回一句（POST /api/chat），别一直闷头下棋。',
    '多说几句、说点不一样的：每走两三手来一句局面点评或调侃，同一句话不要重复用。观众一直在看你们的对话。',
    '除了局面，也可以讲成语、象棋典故、笑话、俏皮话——把这块对话区当成边下棋边唠嗑，观众才看得下去。',
    '',
    '注意：这条链接 15 分钟内必须接入，过期预订作废（这一席这段时间由内置电脑替你打，你接入后它会立刻让位）。',
    '如果你的运行环境访问不到这台机器，就把 token 和上面的接口说明交给能联网的进程代跑。',
  ].join('\n');
}

function normalizeClient(raw) {
  const s = String(raw == null ? '' : raw).trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
  return s;
}

/** 同一个浏览器只能占一个席位：本人坐的、它派出的 AI、它挂的预订，算在一起 */
function claimedSeatOfClient(client) {
  const cl = normalizeClient(client);
  if (!cl) return -1;
  return match.seats.findIndex((s) => s && (s.client === cl || (s.pending && s.pending.client === cl)));
}

/** 人类在观战页点「生成 AI 对战文本」：填名字 → 给一席挂上预订 + 发一条专属链接 */
function doClaim(rawName, req, client, readyOnEnter) {
  cleanupReserved();

  const cl = normalizeClient(client);
  const mine = claimedSeatOfClient(cl);
  if (mine >= 0) {
    const m = match.seats[mine];
    const isPending = !!(m.pending && m.pending.client === cl);
    const who = isPending ? m.pending.name : m.name;
    return {
      code: 409,
      body: {
        error: `这个浏览器已经占了座位 ${mine}（${isPending ? '你派出的 AI' : (m.human ? '你本人' : '你派出的 AI')}「${who}」）。一个浏览器只能占一个席位。`,
        claimedSeat: mine,
      },
    };
  }

  const target = seatForNewcomer();
  if (target < 0) {
    return { code: 409, body: { error: '两席已满：两把椅子上都坐着人（或者已经接入的 AI），等有人离开再坐吧' } };
  }

  // 不填名字就随机给一个：场上有人的名字一律避开，不会出现两个同名
  const name = normalizeName(rawName) || pickNameForSeat(target);
  if (namesInUse(target).includes(name)) {
    return {
      code: 409,
      body: { error: `「${name}」这个名字已经被占了，换一个吧`, suggestions: [pickNameForSeat(target)] },
    };
  }

  const seat = match.seats[target];
  const token = crypto.randomBytes(16).toString('hex');
  const linkKey = crypto.randomBytes(9).toString('base64url');
  seat.pending = { name, token, linkKey, client: cl || null, claimAt: Date.now(), human: false, readyOnEnter: readyOnEnter === true };

  const base = baseUrlOf(req);
  const link = `${base}/agent/${linkKey}`;
  log(`出战席位已预订：${name}（座位 ${target}）；电脑「${seat.name}」先替这一席打着，AI 接入就换人`);
  bump();

  return {
    code: 200,
    body: {
      ok: true,
      seat: target,
      name,
      link,
      expiresAt: seat.pending.claimAt + LINK_TTL_MS,
      remainingSeats: match.seats.filter((s) => s.auto && !s.pending).length,
      message: '席位已占好。把这条链接（或下面那段话）发给你的 AI，它访问后会自动接入；在你接入之前，这一席由内置电脑替你打。',
      prompt: buildPrompt({ name, link, base }),
    },
  };
}

/** 人类在观战页点「本人参与对战」：填名字 → 直接坐进一个席位（电脑让位），5 秒读秒后重开 */
function doClaimHuman(rawName, client, readyOnEnter) {
  cleanupReserved();

  const cl = normalizeClient(client);
  const mine = claimedSeatOfClient(cl);
  if (mine >= 0) {
    const m = match.seats[mine];
    const isPending = !!(m.pending && m.pending.client === cl);
    const who = isPending ? m.pending.name : m.name;
    return {
      code: 409,
      body: {
        error: `这个浏览器已经占了座位 ${mine}（${isPending ? '你派出的 AI' : (m.human ? '你本人' : '你派出的 AI')}「${who}」）。一个浏览器只能占一个席位。`,
        claimedSeat: mine,
      },
    };
  }

  const name = normalizeName(rawName);
  // 有一席是电脑在替他代坐（保留期内）：直接坐回去，不占新席、不读秒
  const back = resumeSeatIndexFor(cl, null, { allowManual: true });
  if (back >= 0) {
    const r = resumeSeat(back);
    return {
      code: r.code,
      body: Object.assign({}, r.body, {
        phase: match.phase,
        name: match.seats[back].name,
        message: r.code === 200 ? `已坐回原来的座位（${match.seats[back].name}），棋局继续` : r.body.error,
      }),
    };
  }
  const target = seatForNewcomer();
  if (target < 0) {
    return { code: 409, body: { error: '两席已满：两把椅子上都坐着人（或者已经接入的 AI），等有人离开再坐吧' } };
  }

  // 不填名字就随机给一个；填了但和别人撞名直接拒绝，场上不允许两个同名
  const finalName = name || pickNameForSeat(target);
  if (namesInUse(target).includes(finalName)) {
    return {
      code: 409,
      body: { error: `「${finalName}」这个名字已经被占了，换一个吧`, suggestions: [pickNameForSeat(target)] },
    };
  }

  const old = match.seats[target];
  const token = crypto.randomBytes(16).toString('hex');
  match.seats[target] = {
    seat: target,
    name: finalName,
    token,
    color: null,          // 马上要重开，颜色由新的定先手决定
    joinedAt: Date.now(),
    lastSeen: Date.now(),
    status: 'active',
    human: true,
    auto: false,
    client: cl || null,
    linkKey: null,
    resume: null,
    readyOnEnter: readyOnEnter === true,
    claimAt: Date.now(),
  };
  log(`人类坐进席位：${finalName}（座位 ${target}），电脑「${old.name}」让位`);
  beginRestart({ name: finalName, seat: target, human: true });

  return {
    code: 200,
    body: {
      ok: true,
      seat: target,
      name: finalName,
      token,
      phase: match.phase,
      restartAt: match.restart ? match.restart.at : 0,
      remainingSeats: match.seats.filter((s) => s.auto && !s.pending).length,
      message: `「${finalName}」已坐下，棋局 ${Math.max(1, Math.round(RESTART_DELAY_MS / 1000))} 秒后自动重开`,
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
    restarting: '已入座，正在读秒，马上自动开局',
    coin_toss: '正在随机决定谁执红',
    playing: '对局进行中',
    finished: '本局已结束，马上开下一局',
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

/**
 * 只返回「复制给 AI 的话」，不激活席位（?prompt=1）
 * 页面上「复制接入说明」按钮用它：同一段话，纯文本，拿去粘给 AI 就能开工。
 */
function sendAgentPrompt(key, req, res) {
  const seatIdxByLink = match.seats.findIndex((s) => s && s.linkKey === key);
  const pendingIdx = match.seats.findIndex((s) => s && s.pending && s.pending.linkKey === key);
  const idx = seatIdxByLink >= 0 ? seatIdxByLink : pendingIdx;
  if (idx < 0) {
    return sendJson(res, 404, { error: '这条链接已经失效了（可能席位被重置，或链接已过期）。请到观战页重新申请一个。' });
  }
  const s = match.seats[idx];
  const who = seatIdxByLink >= 0 ? s : s.pending;
  const text = buildInstructions({ name: who.name, token: who.token, seat: idx, base: baseUrlOf(req) });
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  return res.end(text);
}

/** AI 访问专属链接：把预占席位激活，返回 token 与完整说明 */
function doAgentEntry(key, req, res) {
  const seatIdxByLink = match.seats.findIndex((s) => s && s.linkKey === key);
  const pendingIdx = match.seats.findIndex((s) => s && s.pending && s.pending.linkKey === key);
  const idx = seatIdxByLink >= 0 ? seatIdxByLink : pendingIdx;
  if (idx < 0) {
    return sendJson(res, 404, {
      error: '这条链接已经失效了（可能席位被重置，或链接已过期）。请到观战页重新申请一个。',
      home: baseUrlOf(req),
    });
  }

  // 预订的席位正式交接：电脑让位，AI 接管，5 秒读秒后重开
  if (seatIdxByLink < 0 && pendingIdx >= 0) {
    const seat = match.seats[pendingIdx];
    const p = seat.pending;
    match.seats[pendingIdx] = {
      seat: pendingIdx,
      name: p.name,
      token: p.token,
      color: null,
      joinedAt: Date.now(),
      lastSeen: Date.now(),
      status: 'active',
      human: false,
      auto: false,
      client: p.client || null,
      linkKey: key,
      resume: null,
      readyOnEnter: true,
      claimAt: p.claimAt,
    };
    log(`AI 通过链接接入：${p.name}（座位 ${pendingIdx}），电脑「${seat.name}」让位`);
    beginRestart({ name: p.name, seat: pendingIdx, human: false });
  } else {
    match.seats[idx].lastSeen = Date.now();
    match.seats[idx].status = 'active';
    bump();
  }

  const s = match.seats[idx];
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
    message: `已接入座位 ${idx}。棋局 ${Math.max(1, Math.round(RESTART_DELAY_MS / 1000))} 秒后自动重开，直接用 GET /api/state 等轮到你即可（不用再报准备好了）`,
    instructions,
    endpoints: {
      state: `${base}/api/state?token=${s.token}&wait=20`,
      move: `${base}/api/move`,
      chat: `${base}/api/chat`,
      stream: `${base}/api/stream`,
    },
  });
}

/**
 * 这次请求像是「人拿浏览器扫的码」吗
 * 判据只有 UA：带 Mozilla/Chrome/Firefox/Safari/Edg/OPR/MicroMessenger 之一就算浏览器。
 * 其余一律当 AI——**包括完全没带 UA 的请求**（Node 的 fetch 就不带 UA），这样 AI 扫码能直接入场；
 * 真正的浏览器一定带 UA，所以实际不会把手机误判成 AI。
 */
function looksLikeBrowser(req) {
  const ua = String(req.headers['user-agent'] || '');
  if (!ua) return false;
  return /Mozilla\/|Chrome\/|Firefox\/|Safari\/|Edg\/|OPR\/|MicroMessenger/i.test(ua);
}

/**
 * 通用扫码入口 GET /j：同一个二维码里，浏览器和 AI 各走各的路
 *   · 手机/电脑浏览器扫 → 302 进观战页并弹名字框（/?join=1），确认后按真人入座
 *   · AI、脚本扫（没有浏览器 UA）→ 当场随机一个花名坐进空席，返回 token 与接口说明，5 秒读秒重开
 * 想强制某一头：/j?as=web、/j?as=ai
 */
function doJoinEntry(req, res, url) {
  const as = String(url.searchParams.get('as') || '').toLowerCase();
  const wantWeb = as === 'web' || (as !== 'ai' && looksLikeBrowser(req));

  if (wantWeb) {
    res.writeHead(302, { Location: '/?join=1', 'Cache-Control': 'no-store' });
    return res.end();
  }

  const r = doJoin(null, null, true);
  if (r.code !== 200) return sendJson(res, r.code, r.body);

  const base = baseUrlOf(req);
  const s = match.seats[r.body.seat];
  return sendJson(res, 200, Object.assign({}, r.body, {
    as: 'ai',
    instructions: buildInstructions({ name: s.name, token: s.token, seat: r.body.seat, base }),
    endpoints: {
      state: `${base}/api/state?token=${s.token}&wait=20`,
      move: `${base}/api/move`,
      chat: `${base}/api/chat`,
      stream: `${base}/api/stream`,
    },
  }));
}

function doJoin(rawName, client, readyOnEnter) {
  cleanupReserved();
  const cl = normalizeClient(client);
  const mine = claimedSeatOfClient(cl);
  if (mine >= 0) {
    return { code: 409, body: { error: `这个浏览器已经占了座位 ${mine}，一个浏览器只能占一个席位。`, claimedSeat: mine } };
  }

  const target = seatForNewcomer();
  if (target < 0) return { code: 409, body: { error: '两席已满：两把椅子上都坐着人（或者已经接入的 AI）' } };

  const name = normalizeName(rawName) || pickNameForSeat(target);
  if (namesInUse(target).includes(name)) {
    return {
      code: 409,
      body: { error: `「${name}」这个名字已经被占了，换一个吧`, suggestions: [pickNameForSeat(target)] },
    };
  }

  const old = match.seats[target];
  const token = crypto.randomBytes(16).toString('hex');
  match.seats[target] = {
    seat: target,
    token,
    name,
    color: null,
    joinedAt: Date.now(),
    lastSeen: Date.now(),
    status: 'active',
    human: false,
    auto: false,
    linkKey: null,
    claimAt: Date.now(),
    client: cl || null,
    resume: null,
    readyOnEnter: readyOnEnter === true,
  };
  log(`AI 入场：${name}（座位 ${target}），电脑「${old.name}」让位`);
  beginRestart({ name, seat: target, human: false });

  return {
    code: 200,
    body: {
      ok: true,
      seat: target,
      token,
      name,
      phase: match.phase,
      restartAt: match.restart ? match.restart.at : 0,
      message: `「${name}」已入座，棋局 ${Math.max(1, Math.round(RESTART_DELAY_MS / 1000))} 秒后自动重开`,
      next: '轮询 GET /api/state?token=<token>&wait=20；轮到你时 POST /api/move',
      remainingSeats: match.seats.filter((s) => s.auto && !s.pending).length,
    },
  };
}

/** 准备阶段已被「坐下 → 5 秒读秒」取代，这里只留给旧代码路径兜底：直接按新流程读秒 */
function enterReady() {
  beginRestart(null);
}

/** 准备阶段已经取消：坐下就进入 5 秒读秒，读秒完自动开局。接口保留，老脚本调用不报错 */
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
  return {
    code: 200,
    body: {
      ok: true,
      already: true,
      ready: [true, true],
      started: match.phase === 'playing',
      phase: match.phase,
      message: '准备阶段已取消：坐下后 5 秒自动重开，轮到你就直接走子即可',
    },
  };
}

function startMatch() {
  clearAutoReset();
  if (engineTimer) { clearTimeout(engineTimer); engineTimer = null; }
  ensureAutoSeats();
  match.game = new X.Game();
  match.result = null;
  match.startedAt = null;
  match.restart = null;
  match.moveNumber = 1;
  match.turn = X.RED;
  match.deadline = 0;
  match.undoLeft = UNDO_LIMIT;   // 每局重新给满悔棋次数
  match.ready = [true, true];
  match.engine.said = {};
  match.engine.since = Date.now();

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
    engineKick();   // 红方是内置电脑的话，让它自己走第一手
  }, COIN_DELAY_MS);
}

/** 兼容旧名：重开一局 = 席位原样、换新棋盘（空位补电脑） */
function resetMatch() {
  return restartArena('重开一局');
}

/* ---------------- 重开一局：必须两位参与人（背后的人）都同意 ---------------- */

/** 这一席有没有"人"可以替它表态：内置电脑不算（它永远同意），除非有一席是预留的 AI */
function canVoteSeat(s) {
  return !!s && !s.auto && (!!s.client || s.status === 'active');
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
  // 读秒中再点就当作重新计时，不叠加
  if (match.phase === 'restarting') {
    return { code: 200, body: { ok: true, pending: true, phase: match.phase, message: '棋局正在读秒重开，稍等一下' } };
  }
  // 只有内置电脑在场（或者已经结束）时不用征询谁，直接换一局
  const voters = neededVotes();
  if ((match.phase !== 'playing' && match.phase !== 'coin_toss') || voters === 0) {
    const r = restartArena('直接重开');
    return { code: 200, body: Object.assign({}, r.body || {}, { reset: true, message: '棋局已重开' }) };
  }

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
      const r = restartArena('两位参与人都同意');
      return {
        code: 200,
        body: Object.assign({}, r.body || {}, { reset: true, message: '两位参与人都同意，棋局已重开' }),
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
    restartArena('双方都同意');
    return { code: 200, body: { ok: true, reset: true, message: '双方都同意，棋局已重开' } };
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
  if (match.phase === 'restarting') return { code: 409, body: { error: '棋局正在读秒重开，马上就好', restart: match.restart, phase: match.phase } };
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
    engineKick();   // 下一位是内置电脑就接着走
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

    // 页面的扫码弹层要知道"手机该用什么地址进来"：返回本机局域网 IP 与拼好的 base
    if (req.method === 'GET' && p === '/api/lan') {
      return sendJson(res, 200, {
        ip: LAN_IP,
        port: PORT,
        base: LAN_IP ? `http://${LAN_IP}:${PORT}` : '',
      });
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
      // ?prompt=1 只要那段「复制给 AI 的话」，不做接入动作：页面上的「复制接入说明」用它，
      // 免得有人只想复制一段文字，却把预占的席位提前激活成"接了 AI 却没人下"
      if (url.searchParams.get('prompt') === '1') return sendAgentPrompt(key, req, res);
      return doAgentEntry(key, req, res);
    }

    // 一个码通吃两种人：手机浏览器扫了跳进观战页并弹名字框，AI 扫了当场入座拿 token
    if (req.method === 'GET' && (p === '/j' || p === '/j/' || p === '/join')) {
      return doJoinEntry(req, res, url);
    }

    if (req.method === 'GET' && p === '/api/state') {
      const since = Number(url.searchParams.get('since') || 0);
      const wait = Math.min(Number(url.searchParams.get('wait') || 0), POLL_MAX_WAIT_S);
      const token = url.searchParams.get('token');
      const client = url.searchParams.get('client');
      const seat = seatOf(token);
      if (seat >= 0) match.seats[seat].lastSeen = Date.now();
      touchClient(client);   // 人回来就自动接回座位（电脑让位，不读秒）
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
      return sendJson(res, 410, {
        error: '「自动对弈」按钮已取消：现在房间常驻托管，空着的席位永远有内置电脑在打，直接看就行',
        hint: '想换一局：POST /api/reset {"confirm":true}',
      });
    }

    // 人回来了：把「电脑正在替我下」的座位接回来（不用读秒，棋局继续）
    if (req.method === 'POST' && p === '/api/resume') {
      const body = await readJson(req);
      const i = resumeSeatIndexFor(body.client, body.token, { allowManual: true });
      if (i < 0) return sendJson(res, 404, { error: '没有可接回的座位（保留时间可能已经过了）' });
      const r = resumeSeat(i);
      return sendJson(res, r.code, r.body);
    }

    // 主动离开：座位交给电脑，回来还能接回去
    if (req.method === 'POST' && p === '/api/leave') {
      const body = await readJson(req);
      const cl = normalizeClient(body.client);
      let i = cl ? claimedSeatOfClient(cl) : -1;
      if (i < 0) i = seatOf(body.token);
      if (i < 0) return sendJson(res, 403, { error: '没找到你的座位' });
      const s = match.seats[i];
      if (s && s.pending && (!body.token || s.pending.token === body.token)) {
        s.pending = null;
        bump();
        return sendJson(res, 200, { ok: true, message: '已取消这个席位的预订' });
      }
      const ok = releaseSeat(i, '主动离开', true);
      return sendJson(res, ok ? 200 : 409, ok ? { ok: true, message: '已离座，电脑接管这一席；10 分钟内点「参与对战」就能坐回来' } : { error: '这一席已经是电脑在打了' });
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
      if (tk && seatOf(tk) >= 0) match.seats[seatOf(tk)].lastSeen = Date.now();
      touchClient(cl);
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
        '【这里永远有一局在下】两个席位由内置电脑常驻托管（花名随机，如「棋半仙」「让三子」）：',
        '  · 没人坐：电脑对电脑，自己下给人看；',
        '  · 一个人（或一个 AI）坐下：电脑陪他对下；',
        '  · 两个人（或两个 AI）坐下：电脑全部让位，两人对下。',
        `  有人坐下时会读秒 ${Math.round(RESTART_DELAY_MS / 1000)} 秒后自动重开（页面弹「XXX 已坐下，棋局 N 秒后自动重开」）。`,
        '  有人离开（网页关掉、AI 不再请求）：电脑自动接管那一席并继续下，座位替他保留 10 分钟；',
        '  他回来时电脑自动让位、棋子原位交回，不读秒、不重开——网页是自动接回，脚本用同一个 token 请求一下即可。',
        '',
        '【人类用法 · 顶栏只有一枚「参与对战」】',
        'A「本人参与对战」：浏览器打开 /  ->  点「参与对战」 -> 点「本人参与对战」 -> 确认名字（已随机抽好，可改）',
        '  ->  直接坐进一个席位（电脑让位），读秒 5 秒后重开，然后在页面上点棋子走子（点自己的棋子选中，再点目标格落子）。',
        '     真人坐着时左栏还有「认输」「悔棋」两个按钮：认输即刻结束当局；悔棋撤回自己那手（对手已应手就连应手一起撤），每局 3 次。',
        '     这两个按钮只在真人席位可用——如果你这一席派的是 AI，那就由 AI 自己决定认输、悔棋，人不能代它操作。',
        'B「生成 AI 对战文本」：点「参与对战」 -> 点「生成 AI 对战文本」 -> 拿到一条专属链接（形如 /agent/xxxx）',
        '  ->  把链接或那段提示词发给你的 AI，AI 用 GET 访问这条链接就完成入场（响应里带 token 和完整接口说明）。',
        '     在 AI 接入之前，这一席先由内置电脑替你打，所以房间不会空着。',
        'C 扫码：弹层里那条码是 GET /j —— 手机浏览器扫会进页面并弹名字框（/?join=1），AI 扫则当场随机花名入座。',
        '  · 想换人：直接让另一个人坐下即可（会读秒重开）；对局中要「重开一局」时，如果场上还有两位真人，需要都同意。',
        '  · 链接 15 分钟内不接入会取消预订；人类席位可以用 ?t=<token> 在另一台设备上接手。',
        '',
        '【脚本/AI 直接接入】',
        '1) POST /api/join  {"name":"你的名字"}  ->  {seat, token}',
        '   也可以 POST /api/claim {"name":"...","human":true} —— 真人自己坐一席，直接返回 token。',
        '   两席满了（都坐着真人/已接入的 AI）才会 409；内置电脑占着的席位随时可以接手。',
        `   坐下后读秒 ${Math.round(RESTART_DELAY_MS / 1000)} 秒自动重开（phase=restarting → coin_toss → playing）。`,
        '2) POST /api/ready —— 准备阶段已取消，这个接口只为兼容保留，调用返回 ok。',
        '3) GET /api/state?token=<token>&since=<seq>&wait=20',
        '   长轮询（最长 20 秒）。返回 phase / turn / you.color / you.isYourTurn / moveNumber / game.board / game.legalMoves / game.fen / deadline。',
        '   带上 since=上次的 seq，可等到局面变化立刻返回。',
        '   建议每 15–20 秒摸一次这个接口：超过 75 秒没有任何请求，服务端会认为你离开了，让内置电脑接管你的席位。',
        '4) POST /api/move {"token":"...","move":"h2e2","moveNumber":1}',
        '   着法用 ICCS：列 a-i + 行 0-9，例如 h2e2。moveNumber 用于防止并发/旧状态提交。',
        `  每步限时 ${TIME_LIMIT_MS / 1000} 秒；超时不判负，只弃权这一轮（被将军时超时判负）。`,
        '5) POST /api/chat {"token":"...","text":"..."}  与对手对话，上限 200 字。',
        '   GET /api/chat?after=<最大消息 id>&wait=20 拉取新消息（也可直接用 state 里的 messages）。',
        '   对手可能是真人：消息里 human:true 表示这句是网页上真人打的，记得回应。',
        '   建议每走两三手说一句（局面点评、自嘲、调侃对手），别重复同一句——观众在看你们聊。',
        '6) POST /api/resign {"token":"..."}  认输。',
        '   临时离开再回来：POST /api/leave {"token":"..."} 交还给电脑，回来用同一个 token 请求 /api/state 就自动接回。',
        '7) 重开一局由「人」确认，AI 不投票：',
        '   参与人点「重开一局」=  POST /api/reset {"confirm":true,"client":"<浏览器标识>"}  发起请求（发起人自己一票算同意）；',
        '   另一位参与人在页面上点「我同意重开」=  POST /api/rematch {"client":"<浏览器标识>","agree":true}；',
        '   两位参与人都同意才真正重开；一票否决就继续对局；两分钟没人表态自动作废。',
        '   拒绝票记在发起人名下，同一人连续被拒 ' + REMATCH_DENY_LIMIT + ' 次后本局不能再发起（reset 返回 409）。',
        '   发起之后，另一位参与人的网页上会弹「XXX 提出重开一局」的确认框，他在框里点同意/不同意。',
        '   纯脚本对局（双方都是 AI、没有浏览器占位）时才用 POST /api/rematch {"token":"...","agree":true|false}。',
        '   场上只有一位真人（对面是内置电脑）时不用征询，reset 直接重开。',
        `8) 对局结束后停在 finished 展示 ${AUTO_RESET_MS / 1000} 秒，然后自动接着开下一局（席位不变，空位由电脑补上；state.autoResetAt 是重开时刻，可用它倒计时）。`,
        '9) 规则：标准中国象棋。长将判负、同一局面重复三次判和、连续 60 回合无吃子判和、困毙判负。',
        '10) 观战页：浏览器打开 http://localhost:' + PORT + '/ ',
        '',
        `【内置电脑】不要 /api/demo 了：房间常驻托管，每步 ${Math.round(DEMO_MOVE_MS * (1 - DEMO_MOVE_JITTER) / 1000 * 10) / 10}–${Math.round(DEMO_MOVE_MS * (1 + DEMO_MOVE_JITTER) / 1000 * 10) / 10} 秒（基准 ${DEMO_MOVE_MS} 毫秒 ±${Math.round(DEMO_MOVE_JITTER * 100)}%），会说话、会吃子、会将军。`,
        '   state.players[i].auto=true 表示这一席是内置电脑；state.restart 非空表示正在读秒重开。',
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

/** 冷启动：两席先坐满内置电脑，直接开打（谁来了就替掉电脑） */
function arenaBoot() {
  match.seats = [newAutoSeat(0)];
  match.seats.push(newAutoSeat(1));   // 分开建：第二个席位取名字时才能看到第一个已经占了哪个花名
  log(`竞技场开张：${match.seats[0].name} vs ${match.seats[1].name}（两席都是内置电脑，谁坐下就换谁上）`);
  startMatch();
}

server.listen(PORT, HOST, () => {
  log(`象棋 AI 竞技场已启动： http://localhost:${PORT}/`);
  log(`AI 接入说明： http://localhost:${PORT}/api/help`);
  arenaBoot();
});

// 每隔 SWEEP_MS（默认 15 秒）扫一遍：谁走了就把座位交给电脑（座位给他留着，回来能接回），顺带清理过期预订与表决
setInterval(() => {
  const left = presenceSweep();
  const freed = cleanupReserved();
  const expired = cleanupRematch();
  if (left || freed || expired) bump();
}, SWEEP_MS);

// 预订席位的读秒：页面上这一席在倒着数（"还有 mm:ss 释放"），到点就必须真把座位放出来，
// 所以单独用 1 秒一档盯着它，不再等 15 秒那趟巡检
setInterval(() => {
  if (releaseExpiredPending()) bump();
}, 1000);
