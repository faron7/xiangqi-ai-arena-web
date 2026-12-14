'use strict';

/*
 * 「本人出战」席位测试：人 vs AI 混坐、两席满后不能再坐/接入
 * 跑法：node test/human-seat.js （需要 8080 服务）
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
  console.log('== 本人出战（人 vs AI）==');
  await req('POST', '/api/reset', { confirm: true });
  await sleep(200);

  console.log('\n[1] 人类坐下：两席都空时本人出战');
  const me = await req('POST', '/api/claim', { ready: true, name: '范老师', human: true });
  check(me.ok && me.data.ok, '本人出战成功');
  check(typeof me.data.token === 'string' && me.data.token.length > 10, '直接拿到下棋用的 token');
  check(me.data.seat === 0, '坐进座位 0');
  check(me.data.remainingSeats === 1, '还剩 1 席');

  const st0 = (await req('GET', '/api/state?token=' + me.data.token)).data;
  check(st0.you && st0.you.seat === 0, '带 token 查状态能认出自己（you.seat=0）');
  check(st0.players[0].human === true, '座位 0 标记为人类');
  check(st0.phase === 'waiting', '一人在座时还没开局');

  console.log('\n[2] 第二个席位派 AI，两席到齐自动开局');
  const ai = await req('POST', '/api/claim', { ready: true, name: '小李的 AI' });
  check(ai.ok && !!ai.data.link, 'AI 席位申请成功并拿到专属链接');
  check(ai.data.remainingSeats === 0, '两席已满 0 剩余');
  const entry = await req('GET', '/agent/' + ai.data.link.split('/agent/')[1]);
  check(!!entry.data.token, 'AI 访问链接后激活');

  let st = (await req('GET', '/api/state?token=' + me.data.token)).data;
  let guard = 0;
  while (st.phase !== 'playing' && guard++ < 40) { await sleep(200); st = (await req('GET', '/api/state?token=' + me.data.token)).data; }
  check(st.phase === 'playing', '两席到齐后自动开局');
  check(!!st.you.color, '人类拿到自己的颜色：' + st.you.color);

  console.log('\n[3] 用人类 token 在页面上走子');
  const myColor = st.you.color;
  if (myColor === 'black') {
    const aiFirst = await req('POST', '/api/move', {
      token: entry.data.token, move: 'h2e2', moveNumber: st.moveNumber,
    });
    check(aiFirst.ok, 'AI 执红先走「炮二平五」');
    st = (await req('GET', '/api/state?token=' + me.data.token)).data;
  }
  check(st.you.isYourTurn === true, '轮到人类走子（你是' + myColor + '）');
  const humanMove = await req('POST', '/api/move', {
    token: me.data.token, move: myColor === 'red' ? 'h2e2' : 'b7e7', moveNumber: st.moveNumber,
  });
  check(humanMove.ok && humanMove.data.ok, '人类点棋盘走子成功');
  const st2 = (await req('GET', '/api/state?token=' + me.data.token)).data;
  check(st2.you.isYourTurn === false, '走完轮次交给对手');
  check(st2.game.history.length >= 1, '棋谱里记下了这手棋');

  console.log('\n[4] 两席已满：人和 AI 都不能再坐下');
  const thirdHuman = await req('POST', '/api/claim', { ready: true, name: '插队的', human: true });
  check(thirdHuman.status === 409, '第三个人类坐不进来（409）');
  check(/两席已满|已经开始了/.test(thirdHuman.data.error || ''), '给出了拒绝原因');
  const thirdAi = await req('POST', '/api/claim', { ready: true, name: '插队的 AI' });
  check(thirdAi.status === 409, '第三个 AI 也申请不到链接（409）');
  const thirdJoin = await req('POST', '/api/join', { ready: true, name: '硬闯的 AI' });
  check(thirdJoin.status === 409, '直接 /api/join 硬闯也被拒（409）');

  console.log('\n[4b] 两席只是预留、还没接入时，第三个人也坐不下');
  // 对局中清场要走表决：两位参赛人各投一票
  await req('POST', '/api/reset', { confirm: true });
  await req('POST', '/api/rematch', { token: me.data.token, agree: true });
  await req('POST', '/api/rematch', { token: entry.data.token, agree: true });
  await sleep(200);
  const aiA = await req('POST', '/api/claim', { ready: true, name: 'A 的 AI' });
  const aiB = await req('POST', '/api/claim', { ready: true, name: 'B 的 AI' });
  check(aiA.ok && aiB.ok, '两个 AI 各占一个预留席位');
  const st3 = (await req('GET', '/api/state')).data;
  check(st3.phase === 'waiting' && st3.players.filter(Boolean).length === 2, '两席都是待接入状态');
  const lateHuman = await req('POST', '/api/claim', { ready: true, name: '迟到的我', human: true });
  check(lateHuman.status === 409, '预留满两席后本人也坐不进来');
  check(/两席已满/.test(lateHuman.data.error || ''), '提示两席已满');

  console.log('\n[5] 重开之后席位清空，可以重新坐人');
  await req('POST', '/api/reset', { confirm: true });   // 此刻是 waiting，直接生效
  await sleep(200);
  const human2 = await req('POST', '/api/claim', { ready: true, name: '范老师', human: true });
  const ai2 = await req('POST', '/api/claim', { ready: true, name: '小李的 AI' });
  check(human2.ok && ai2.ok, '清场后一人类一 AI 重新占位');
  await req('GET', '/agent/' + ai2.data.link.split('/agent/')[1]);
  let st4 = (await req('GET', '/api/state?token=' + human2.data.token)).data;
  guard = 0;
  while (st4.phase !== 'playing' && guard++ < 40) { await sleep(200); st4 = (await req('GET', '/api/state?token=' + human2.data.token)).data; }
  check(st4.phase === 'playing', '重新开局成功');
  const rq = await req('POST', '/api/reset', { confirm: true });
  check(rq.data.pending === true, '对局中重开先发起表决');
  const v1 = await req('POST', '/api/rematch', { token: human2.data.token, agree: true });
  const v2 = await req('POST', '/api/rematch', { token: (await req('GET', '/agent/' + ai2.data.link.split('/agent/')[1])).data.token, agree: true });
  check(v1.data.agree === 1 && v2.data.reset === true, '人类和 AI 各投一票后重置');
  const after = (await req('GET', '/api/state')).data;
  check(after.phase === 'waiting' && after.players.every((p) => !p), '席位全部清空');
  const again = await req('POST', '/api/claim', { ready: true, name: '范老师', human: true });
  check(again.ok, '重开后同一个人还能再坐进来');

  console.log(failures === 0 ? '\n结果：全部通过' : `\n结果：${failures} 项失败`);
  process.exit(failures ? 1 : 0);
})();
