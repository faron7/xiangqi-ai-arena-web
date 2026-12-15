'use strict';

/*
 * 「本人出战」席位测试：人 / 派出去的 AI / 内置电脑混坐
 *   - 刚启动：两席都是内置电脑，马上自己下
 *   - 人坐下：电脑让位，读秒后重开
 *   - 第二席派 AI：AI 接入即换人，再读秒
 *   - 两席坐满：第三个人 / 第三个 AI 都坐不进来
 * 跑法：node test/human-seat.js （需要 8080 服务，RESTART_DELAY_MS 应当很小）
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
  else { failures++; console.log('  FAIL ' + msg); }
};

(async () => {
  console.log('== 本人出战（人 / AI / 内置电脑混坐）==');

  console.log('\n[1] 刚启动：两席由内置电脑坐着');
  const boot = (await req('GET', '/api/state')).data;
  check(boot.autoSeats && boot.autoSeats.length === 2, '两席都是内置电脑');
  check(boot.players.every((p) => p && p.auto === true), '两席都标了 auto');
  check(!!boot.players[0].name && !!boot.players[1].name, '电脑起了花名：' + boot.players.map((p) => p.name).join(' vs '));

  console.log('\n[2] 人类坐下：电脑让位 + 读秒重开');
  const me = await req('POST', '/api/claim', { name: '范老师', human: true, client: 'bSEAT_ME' });
  check(me.ok && me.data.ok, '本人出战成功');
  check(typeof me.data.token === 'string' && me.data.token.length > 10, '直接拿到下棋用的 token');
  check(me.data.seat === 0 || me.data.seat === 1, '坐进座位 ' + me.data.seat);
  const st0 = await req('GET', '/api/state?token=' + me.data.token + '&client=bSEAT_ME');
  check(st0.data.you && st0.data.you.seat === me.data.seat, '带 token 查状态能认出自己');
  check(st0.data.players[me.data.seat].human === true, '这一席标记为人类');
  check(st0.data.autoSeats.length === 1, '只剩 1 席是电脑');

  console.log('\n[3] 第二席派 AI：接入后换人，两席坐满');
  const ai = await req('POST', '/api/claim', { name: '小李的 AI', client: 'bSEAT_AI' });
  check(ai.ok && !!ai.data.link, 'AI 席位申请成功并拿到专属链接');
  check(/内置电脑/.test(ai.data.message || ''), '接入前由内置电脑先替它打：' + ai.data.message);
  const entry = await req('GET', '/agent/' + ai.data.link.split('/agent/')[1]);
  check(!!entry.data.token, 'AI 访问链接后激活');

  let st = null;
  let guard = 0;
  do { await sleep(200); st = (await req('GET', '/api/state?token=' + me.data.token + '&client=bSEAT_ME')).data; } while (st.phase !== 'playing' && guard++ < 60);
  check(st.phase === 'playing', '读秒结束后开局');
  check(st.autoSeats.length === 0, '两席都换成人 / AI 了');
  check(!!st.you.color, '人类拿到自己的颜色：' + st.you.color);

  console.log('\n[4] 两席坐满：第三个人、第三个 AI 都坐不进来');
  const thirdHuman = await req('POST', '/api/claim', { name: '插队的', human: true, client: 'bSEAT_LATE' });
  check(thirdHuman.status === 409, '第三个人类坐不进来（409）');
  check(/两席已满/.test(thirdHuman.data.error || ''), '给出了拒绝原因：' + thirdHuman.data.error);
  const thirdAi = await req('POST', '/api/claim', { name: '插队的 AI', client: 'bSEAT_LATE2' });
  check(thirdAi.status === 409, '第三个 AI 也申请不到链接（409）');

  console.log('\n[5] 同一个浏览器不能占两席');
  const again = await req('POST', '/api/claim', { name: '范老师二号', human: true, client: 'bSEAT_ME' });
  check(again.status === 409, '已占一席的浏览器再坐被拒（409）');

  console.log('\n[6] 用人类 token 在页面上走子');
  const myToken = me.data.token;
  let cur = (await req('GET', '/api/state?token=' + myToken + '&client=bSEAT_ME')).data;
  if (!cur.you.isYourTurn) {
    const other = await req('POST', '/api/move', {
      token: entry.data.token, move: cur.game.legalMoves[0], moveNumber: cur.moveNumber,
    });
    check(other.ok, 'AI 先走一手');
    cur = (await req('GET', '/api/state?token=' + myToken + '&client=bSEAT_ME')).data;
  }
  check(cur.you.isYourTurn === true, '轮到人类走子（你是' + cur.you.color + '）');
  const humanMove = await req('POST', '/api/move', {
    token: myToken, move: cur.game.legalMoves[0], moveNumber: cur.moveNumber,
  });
  check(humanMove.ok && humanMove.data.ok, '人类点棋盘走子成功');
  const st2 = (await req('GET', '/api/state?token=' + myToken + '&client=bSEAT_ME')).data;
  check(st2.you.isYourTurn === false, '走完轮次交给对手');
  check(st2.game.history.length >= 1, '棋谱里记下了这手棋');

  console.log('\n[7] 重开一局：两人都在座，走表决');
  const rq = await req('POST', '/api/reset', { confirm: true });
  check(rq.data.pending === true, '对局中重开先发起表决');
  const v1 = await req('POST', '/api/rematch', { token: myToken, agree: true });
  const v2 = await req('POST', '/api/rematch', { token: entry.data.token, agree: true });
  check(v1.data.agree === 1 && v2.data.reset === true, '两票同意后重开');
  await sleep(300);
  const after = (await req('GET', '/api/state?token=' + myToken + '&client=bSEAT_ME')).data;
  check(after.phase === 'playing' || after.phase === 'coin_toss', '重开后直接开新局：' + after.phase);
  check(after.players.filter((p) => p && !p.auto).length === 2, '重开保留两席人马，没有清场');
  check(after.game.history.length === 0, '新局棋谱是空的');

  console.log(failures === 0 ? '\n结果：全部通过' : `\n结果：${failures} 项失败`);
  process.exit(failures ? 1 : 0);
})();