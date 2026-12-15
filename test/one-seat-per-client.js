/**
 * 一个浏览器只能占一个席位：本人坐的 + 它派出去的 AI，合起来算一个占位者。
 * 需服务已在 BASE 上运行（默认 http://localhost:8080），房间会被清空。
 */
const BASE = process.env.BASE || 'http://localhost:8080';

let pass = 0;
let fail = 0;

function check(name, cond, extra) {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${extra ? '  → ' + extra : ''}`);
  }
}

async function api(path, opts) {
  const res = await fetch(BASE + path, opts);
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  return { status: res.status, body };
}

function post(path, obj) {
  return api(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(obj || {}),
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  console.log('=== 一个浏览器只能占一个席位 ===\n');

  // 0. 刚启动：两席都是内置电脑
  await post('/api/reset', { confirm: true });
  await sleep(400);
  let s = await api('/api/state');
  if (!(s.body.autoSeats || []).length) {
    console.log('房间不是刚启动的样子，先重启服务再跑这个测试');
    process.exit(1);
  }

  // 1. 浏览器 X 先「派 AI 出战」，占座位 0（reserved）
  const ca = await post('/api/claim', { name: '老张的 AI', client: 'clientX' });
  check('浏览器 X 派 AI：占位成功', ca.status === 200 && ca.body.seat === 0, JSON.stringify(ca.body));
  check('返回了专属链接', typeof ca.body.link === 'string' && ca.body.link.includes('/agent/'), ca.body.link);
  const linkKey = String(ca.body.link).split('/agent/')[1];

  // 2. 同一浏览器 X 再「本人出战」→ 必须被拒
  const ca2 = await post('/api/claim', { name: '老张', human: true, client: 'clientX' });
  check('同一浏览器再本人出战：被拒 409', ca2.status === 409, ca2.body && ca2.body.error);
  check('报错说明「一个浏览器只能占一个席位」', /一个浏览器只能占一个席位/.test((ca2.body && ca2.body.error) || ''), ca2.body && ca2.body.error);
  check('报错指出了它已经占的座位', (ca2.body && ca2.body.claimedSeat) === 0, JSON.stringify(ca2.body));

  // 3. 同一浏览器 X 再派第二个 AI → 也被拒
  const ca3 = await post('/api/claim', { name: '老张的 AI 二号', client: 'clientX' });
  check('同一浏览器再派第二个 AI：被拒 409', ca3.status === 409, ca3.body && ca3.body.error);

  // 4. 浏览器 X 通过 /api/join 硬闯 → 也被拒
  const ca4 = await post('/api/join', { name: '硬闯的 AI', client: 'clientX' });
  check('同一浏览器 /api/join 硬闯：被拒 409', ca4.status === 409, ca4.body && ca4.body.error);

  // 5. 浏览器 Y 本人出战 → 坐座位 1
  const cb = await post('/api/claim', { name: '李老师', human: true, client: 'clientY' });
  check('另一个浏览器本人出战：成功坐进座位 1', cb.status === 200 && cb.body.seat === 1, JSON.stringify(cb.body));

  // 6. state 里能查到各自的 claimedSeat
  s = await api('/api/state?client=clientX');
  check('浏览器 X 的 state.claimedSeat = 0', s.body.claimedSeat === 0, String(s.body.claimedSeat));
  s = await api('/api/state?client=clientY');
  check('浏览器 Y 的 state.claimedSeat = 1', s.body.claimedSeat === 1, String(s.body.claimedSeat));
  s = await api('/api/state?client=someoneElse');
  check('没占位的浏览器 claimedSeat = null', s.body.claimedSeat === null, String(s.body.claimedSeat));

  // 7. 第三个浏览器想挤进来 → 两席已满
  const cc = await post('/api/claim', { name: '老王', human: true, client: 'clientZ' });
  check('第三位参与人：被拒 409（席位满）', cc.status === 409, cc.body && cc.body.error);

  // 8. 让座位 0 的 AI 真的接入（模拟 AI 打开专属链接）
  const agent = await api('/agent/' + linkKey, { headers: { Accept: 'application/json' } });
  check('AI 打开专属链接：拿到 token', agent.status === 200 && !!agent.body.token, JSON.stringify(agent.body));
  await sleep(600);
  // 接入会触发读秒（默认 5 秒、回归里设 0），这里轮询等它读完，别把测试绑死在某个读秒时长上
  for (let i = 0; i < 40; i++) {
    s = await api('/api/state');
    if (s.body.phase !== 'restarting') break;
    await sleep(250);
  }
  check('两席到齐：开始定先手/对局', s.body.phase === 'coin_toss' || s.body.phase === 'playing' || s.body.phase === 'finished', s.body.phase);

  // 9. 对局已开始，同浏览器 X 再坐 → 仍然被拒
  const ca5 = await post('/api/claim', { name: '老张', human: true, client: 'clientX' });
  check('开局后同一浏览器再坐：被拒', ca5.status === 409, ca5.body && ca5.body.error);

  // 10. 重开一局：两位各投一票；席位保留，占位关系不变
  const hTok = cb.body.token;
  await post('/api/reset', { confirm: true });
  await sleep(600);
  await post('/api/rematch', { token: hTok, agree: true });
  await sleep(600);
  await post('/api/rematch', { token: agent.body.token, agree: true });
  await sleep(800);

  s = await api('/api/state');
  check('双方同意后重开一局（没有清场）', (s.body.players || []).filter((p) => p && !p.auto).length === 2, JSON.stringify(s.body.phase));
  s = await api('/api/state?client=clientX');
  check('重开后浏览器 X 仍然占着座位 0', s.body.claimedSeat === 0, String(s.body.claimedSeat));

  // 11. X 让它的 AI 离座 → 电脑代坐；这张记录是挂在那只 AI 的 token 上的
  const leave = await post('/api/leave', { client: 'clientX' });
  check('浏览器 X 主动离座成功', leave.status === 200, JSON.stringify(leave.body));
  s = await api('/api/state?client=clientX');
  check('离座后 X 的占位释放（claimedSeat=null）', s.body.claimedSeat === null, String(s.body.claimedSeat));
  s = await api('/api/state?token=' + agent.body.token);
  check('离座后给那只 AI 留下了接回记录', !!s.body.myResume, JSON.stringify(s.body.myResume));
  check('这条记录是「主动离座」，要它自己坐回来', s.body.myResume && s.body.myResume.auto === false, JSON.stringify(s.body.myResume));
  const ca6 = await post('/api/claim', { name: '老张', human: true, client: 'clientX' });
  check('离座后同一浏览器可以本人坐进来', ca6.status === 200 && ca6.body.seat === 0, JSON.stringify(ca6.body));

  // 12. 两席都有人时，再派 AI 一样被拒
  const cb2 = await post('/api/claim', { name: '老李的 AI', client: 'clientY' });
  check('已占一席的浏览器再派 AI：被拒 409', cb2.status === 409, cb2.body && cb2.body.error);

  // 13. 两席满时，不带 client 的脚本也挤不进来
  const j1 = await post('/api/join', { name: '脚本 A' });
  check('两席满时脚本入场也被拒（409）', j1.status === 409, JSON.stringify(j1.body));

  console.log(`\n结果：${fail ? '失败 ' + fail + ' 项 / ' : '全部通过 / '}共 ${pass + fail} 项（通过 ${pass}）`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
