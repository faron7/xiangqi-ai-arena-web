'use strict';

/*
 * 「本人席位专属操作」测试：认输 / 悔棋
 *   1) 网页上真人坐的那一席：可以认输、可以悔棋（每局 3 次，全局额度）
 *   2) 派出去的 AI / 内置电脑坐的那一席：人不能替它认输 / 悔棋（403）
 *   3) 观战者：认输 / 悔棋一律 403
 * 跑法：node test/human-ops.js （需要 8080 服务，RESTART_DELAY_MS 应当很小）
 */

const BASE = process.env.BASE || 'http://localhost:8080';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function req(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, ok: res.ok, data };
}

let failures = 0;
const check = (cond, msg) => {
  if (cond) console.log('  PASS ' + msg);
  else { failures++; console.log('  ' + 'FAIL' + ' ' + msg); }
};

(async () => {
  console.log('== 本人席位专属操作（认输 / 悔棋）==');
  const CL_H = 'bOPS_HUMAN';
  const CL_A = 'bOPS_AI';

  const boot = await req('GET', '/api/state');
  check(boot.data.autoSeats && boot.data.autoSeats.length === 2, '刚启动时两席都是内置电脑');

  await req('POST', '/api/reset', { confirm: true });
  await sleep(200);

  const refresh = async () => (await req('GET', '/api/state?token=' + h.data.token + '&client=' + CL_H)).data;
  const waitPhase = async (want, tries = 60) => {
    let st = await refresh();
    let guard = 0;
    while (st.phase !== want && guard++ < tries) { await sleep(200); st = await refresh(); }
    return st;
  };

  console.log('\n[1] 一真人 + 一个派出去的 AI');
  const h = await req('POST', '/api/claim', { name: '范老师', human: true, client: CL_H });
  check(h.ok && h.data.ok, '本人出战成功');
  check(/已坐下/.test(h.data.message || ''), '落座文案：' + h.data.message);
  const a = await req('POST', '/api/claim', { name: '小李的 AI', client: CL_A });
  check(!!a.data.link, '派 AI 出战，拿到专属链接');
  const entry = await req('GET', '/agent/' + a.data.link.split('/agent/')[1]);
  check(!!entry.data.token, 'AI 访问链接后接入');
  const aiToken = entry.data.token;
  const st0 = await refresh();
  check(st0.phase === 'restarting' || st0.phase === 'playing', 'AI 接入后进入读秒或已经开局：' + st0.phase);

  console.log('\n[2] AI 席位：网页不能代它认输 / 悔棋');
  const aiResignByBrowser = await req('POST', '/api/resign', { client: CL_A });
  check(aiResignByBrowser.status === 403, '网页替 AI 认输被拒（403）');
  const aiUndoByBrowser = await req('POST', '/api/undo', { client: CL_A });
  check(aiUndoByBrowser.status === 403, '网页替 AI 悔棋被拒（403）');

  console.log('\n[3] 读秒到点自动开局');
  const st1 = await waitPhase('playing');
  check(st1.phase === 'playing', '读完秒后开局');
  check(st1.you && st1.you.human === true, '状态里能认出这一席是本人（you.human=true）');
  check(st1.undoLeft === 3, '开局悔棋额度是 3 次');

  const myToken = h.data.token;
  const myColor = st1.you.color;

  async function playMine() {
    let st = await refresh();
    if (!st.you.isYourTurn) return { ok: false, data: { error: '没轮到我' } };
    return req('POST', '/api/move', { token: myToken, move: st.game.legalMoves[0], moveNumber: st.moveNumber });
  }
  async function playTheirs() {
    let st = await refresh();
    if (st.you.isYourTurn) return { ok: false, data: { error: '轮到我，不该对手走' } };
    return req('POST', '/api/move', { token: aiToken, move: st.game.legalMoves[0], moveNumber: st.moveNumber });
  }

  console.log('\n[4] 悔棋：先撤自己刚走那手');
  let st = await refresh();
  if (!st.you.isYourTurn) { const r = await playTheirs(); check(r.ok, '对手（AI）先走一手'); }
  st = await refresh();
  check(st.you.isYourTurn === true, '轮到真人走子');
  const base0 = st.game.history.length;
  const mv1 = await playMine();
  check(mv1.ok && mv1.data.ok, '真人走一手（' + mv1.data.iccs + '）');
  const undo1 = await req('POST', '/api/undo', { client: CL_H });
  check(undo1.ok && undo1.data.removed === 1, '悔棋撤回 1 手');
  st = await refresh();
  check(st.game.history.length === base0, '棋谱回到走子之前（' + st.game.history.length + ' 手）');
  check(st.undoLeft === 2, '悔棋额度 3 → 2');
  check(st.you.isYourTurn === true, '悔棋后重新轮到自己想棋');
  check(mv1.data.ok && st.game.fen !== undefined, '局面能重新生成 FEN');

  console.log('\n[5] 悔棋：对手已应手时，连对手那手一起撤');
  st = await refresh();
  if (!st.you.isYourTurn) await playTheirs();
  st = await refresh();
  const base1 = st.game.history.length;
  await playMine();
  await playTheirs();
  st = await refresh();
  check(st.game.history.length === base1 + 2, '双方各走一手（共 ' + (base1 + 2) + ' 手）');
  const undo2 = await req('POST', '/api/undo', { client: CL_H });
  check(undo2.ok && undo2.data.removed === 2, '一次撤回 2 手（自己 + 对手应手）');
  st = await refresh();
  check(st.game.history.length === base1, '棋谱回到两手指前（' + st.game.history.length + ' 手）');
  check(st.undoLeft === 1, '悔棋额度 2 → 1');
  check(st.you.isYourTurn === true, '又轮到自己重新走');

  console.log('\n[6] 悔棋：第 3 次用完后不能再悔');
  st = await refresh();
  if (!st.you.isYourTurn) await playTheirs();
  await playMine();
  await playTheirs();
  const undo3 = await req('POST', '/api/undo', { client: CL_H });
  check(undo3.ok && undo3.data.undoLeft === 0, '第 3 次悔棋成功，额度清零');
  const undo4 = await req('POST', '/api/undo', { client: CL_H });
  check(undo4.status === 409, '第 4 次悔棋被拒（409）');
  check(/用完/.test(undo4.data.error || ''), '提示次数已用完');

  console.log('\n[7] 观战者不能认输 / 悔棋');
  const spectatorResign = await req('POST', '/api/resign', {});
  check(spectatorResign.status === 403, '没有 client 的认输被拒（403）');
  const spectatorUndo = await req('POST', '/api/undo', { client: 'bOPS_NOBODY' });
  check(spectatorUndo.status === 403, '没占席位的浏览器悔棋被拒（403）');

  console.log('\n[8] 真人认输：当局立刻结束');
  const resign = await req('POST', '/api/resign', { client: CL_H });
  check(resign.ok && resign.data.ok, '网页上点认输成功');
  check(resign.data.result && resign.data.result.type === 'resign', '结果类型是 resign');
  check(resign.data.result.winner === (myColor === 'red' ? 'black' : 'red'), '判对手获胜');
  check(/认输/.test(resign.data.result.reason || ''), '结果说明里写了认输：' + resign.data.result.reason);
  st = await refresh();
  check(st.phase === 'finished', '房间进入结束态');
  check(st.autoResetAt > 0, '带有自动清场时间点');
  const undoAfterEnd = await req('POST', '/api/undo', { client: CL_H });
  check(undoAfterEnd.status === 409, '结束后不能再悔棋（409）');

  console.log(failures === 0 ? '\n结果：全部通过' : `\n结果：${failures} 项失败`);
  process.exit(failures ? 1 : 0);
})();
