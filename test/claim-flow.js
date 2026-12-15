'use strict';

/*
 * 出战席位链路测试：
 * 人类填名字申请专属链接 → 两席占满后拒绝新申请 → AI 通过链接接入 → 自动开局 → 能走棋
 * 跑法：node test/claim-flow.js       （需要服务已启动在 8080）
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
function check(cond, msg) {
  if (cond) {
    console.log('  PASS ' + msg);
  } else {
    failures++;
    console.log('  FAIL ' + msg);
  }
}

const keyOf = (link) => link.split('/agent/')[1];

(async () => {
  console.log('== 出战席位链路测试 ==');
  await req('POST', '/api/reset', { confirm: true });
  await sleep(300);

  console.log('\n[1] 两个人各自申请席位');
  const a = await req('POST', '/api/claim', { name: '老张', client: 'bCLAIM_A' });
  check(a.status === 200 && a.data.ok, '老张 申请成功');
  const b = await req('POST', '/api/claim', { name: '小李', client: 'bCLAIM_B' });
  check(b.status === 200 && b.data.ok, '小李 申请成功');
  check(a.data.link.includes('/agent/') && a.data.link !== b.data.link, '两条链接互不相同');
  check(!!a.data.prompt && a.data.prompt.includes('老张'), '返回了写给 AI 的提示词且含名字');
  console.log('     链接1：' + a.data.link);
  console.log('     链接2：' + b.data.link);

  console.log('\n[2] 满两席后拒绝第三个申请');
  const c = await req('POST', '/api/claim', { name: '老王', client: 'bCLAIM_C' });
  check(c.status === 409, '第三个申请被拒（409）');
  check(String(c.data.error).includes('两席已满'), '错误文案说明席位已满');

  // 预订没接入之前，对外要报 reserved（页面据此显示「待接入」、并把这席算作已占用）
  const stReserved = (await req('GET', '/api/state')).data;
  const reservedSeats = (stReserved.players || []).filter((p) => p && p.status === 'reserved');
  check(reservedSeats.length === 2, '两席都是 reserved（等接入）：' + reservedSeats.length);
  check(reservedSeats.every((p) => typeof p.expiresAt === 'number' && p.expiresAt > Date.now()), '预订都带未来的过期时刻');

  console.log('\n[3] 接入信息能找回来，但只给本人');
  const stMine = (await req('GET', '/api/state?client=bCLAIM_A')).data;
  check(stMine.players[a.data.seat].linkKey === keyOf(a.data.link), '本人浏览器取回了自己那席的 linkKey（页面凭它重开二维码）');
  const stOther = (await req('GET', '/api/state?client=bCLAIM_Z')).data;
  check(stOther.players[a.data.seat].linkKey === null, '别的浏览器看不到这条 linkKey');

  console.log('\n[4] ?prompt=1 只取说明，不动席位');
  const pr = await req('GET', '/agent/' + keyOf(a.data.link) + '?prompt=1');
  check(pr.status === 200 && typeof pr.data === 'string' && pr.data.includes('老张'), '返回纯文本说明，且带上了花名');
  const stAfterPrompt = (await req('GET', '/api/state')).data;
  check(stAfterPrompt.players[a.data.seat].status === 'reserved', '取了说明之后席位仍是「待接入」（没被激活）');

  console.log('\n[5] 重名被拒');
  const d = await req('POST', '/api/claim', { name: '老张', client: 'bCLAIM_D' });
  check(d.status === 409, '重名被拒（409）');

  console.log('\n[6] 两个 AI 分别访问自己的链接');
  const e1 = await req('GET', '/agent/' + keyOf(a.data.link));
  check(e1.status === 200 && !!e1.data.token, 'AI1 通过链接拿到 token');
  check(e1.data.name === '老张', 'AI1 的参赛名 = 申请时填的名字');
  check(!!e1.data.instructions && e1.data.instructions.includes(e1.data.token), '返回了含 token 的完整说明');
  const e2 = await req('GET', '/agent/' + keyOf(b.data.link));
  check(e2.status === 200 && !!e2.data.token, 'AI2 通过链接拿到 token');

  console.log('\n[7] 同一链接再次访问应幂等（断线重连）');
  const again = await req('GET', '/agent/' + keyOf(a.data.link));
  check(again.status === 200 && again.data.token === e1.data.token, '重复访问拿到同一个 token');

  console.log('\n[8] 两席接入后自动开局');
  // 接入会触发读秒（RESTART_DELAY_MS，回归里设 0、默认 5 秒），这里轮询等它读完再断言，
  // 免得测试绑死在某个读秒时长上
  let st = (await req('GET', '/api/state')).data;
  let bootWait = 0;
  while (!st.coin && bootWait++ < 60) {
    await sleep(150);
    st = (await req('GET', '/api/state')).data;
  }
  check(st.phase !== 'waiting', '已离开 waiting（当前 phase=' + st.phase + '）');
  check(st.players && st.players.every((p) => p && p.status === 'active'), '两席状态都变为 active');
  check(!!st.coin, '已经定过先手');

  let guard = 0;
  while (st.phase !== 'playing' && guard++ < 40) {
    await sleep(250);
    st = (await req('GET', '/api/state')).data;
  }
  check(st.phase === 'playing', '进入 playing');

  console.log('\n[9] 按颜色各走一步');
  const redIsA = st.coin.redSeat === e1.data.seat;
  const red = redIsA ? e1.data.token : e2.data.token;
  const black = redIsA ? e2.data.token : e1.data.token;
  const redName = redIsA ? '老张' : '小李';
  const blackName = redIsA ? '小李' : '老张';
  check(st.turn === 'red', '红方先行');

  const mv1 = await req('POST', '/api/move', { token: red, move: 'h2e2', moveNumber: st.moveNumber });
  check(mv1.status === 200 && mv1.data.ok, `${redName}（红）走炮二平五`);

  const s2 = (await req('GET', '/api/state')).data;
  check(s2.turn === 'black' && s2.moveNumber === st.moveNumber + 1, '轮到黑方，moveNumber 递增');

  const mv2 = await req('POST', '/api/move', { token: black, move: 'b7e7', moveNumber: s2.moveNumber });
  check(mv2.status === 200 && mv2.data.ok, `${blackName}（黑）走炮2平5`);

  console.log('\n[10] 越权提交被拒');
  const wrong = await req('POST', '/api/move', { token: black, move: 'b7e7', moveNumber: s2.moveNumber + 1 });
  check(wrong.status === 409, '黑方在轮到红方时提交被拒（409）');
  check(String(wrong.data.error).includes('还没轮到'), '错误文案说明还没轮到他');

  console.log('\n[11] 重开一局：必须双方都同意');
  const rq = await req('POST', '/api/reset', { confirm: true });
  check(rq.status === 200 && rq.data.pending === true, '对局中请求重开只发起表决，不直接重置');
  const s3 = (await req('GET', '/api/state')).data;
  check(!!s3.rematch && s3.rematch.need === 2, 'state 里出现 rematch 请求，需要 2 票');

  const v1 = await req('POST', '/api/rematch', { token: red, agree: true });
  check(v1.status === 200 && v1.data.reset === false && v1.data.agree === 1, '只有一方同意时还不重置');
  const v2 = await req('POST', '/api/rematch', { token: black, agree: true });
  check(v2.status === 200 && v2.data.reset === true, '两方都同意才真正重置');

  const s4 = (await req('GET', '/api/state')).data;
  check(s4.players.filter((p) => p && !p.auto).length === 2, '重开后两席人马保留（不清场）',
    (s4.players || []).map((p) => p && p.name));
  check(s4.game && s4.game.history.length === 0, '新局棋谱清空');

  console.log(failures === 0 ? '\n结果：全部通过' : `\n结果：${failures} 项失败`);
  process.exit(failures ? 1 : 0);
})();
