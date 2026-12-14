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

  // 0. 清场
  await post('/api/reset', { confirm: true });
  await sleep(1200);
  let s = await api('/api/state');
  if (s.body.phase !== 'waiting' || (s.body.players || []).some(Boolean)) {
    console.log('房间不是空的，先重启服务再跑这个测试');
    process.exit(1);
  }

  // 1. 浏览器 X 先「派 AI 出战」，占座位 0（reserved）
  const ca = await post('/api/claim', { ready: true, name: '老张的 AI', client: 'clientX' });
  check('浏览器 X 派 AI：占位成功', ca.status === 200 && ca.body.seat === 0, JSON.stringify(ca.body));
  check('返回了专属链接', typeof ca.body.link === 'string' && ca.body.link.includes('/agent/'), ca.body.link);
  const linkKey = String(ca.body.link).split('/agent/')[1];

  // 2. 同一浏览器 X 再「本人出战」→ 必须被拒
  const ca2 = await post('/api/claim', { ready: true, name: '老张', human: true, client: 'clientX' });
  check('同一浏览器再本人出战：被拒 409', ca2.status === 409, ca2.body && ca2.body.error);
  check('报错说明「一个浏览器只能占一个席位」', /一个浏览器只能占一个席位/.test((ca2.body && ca2.body.error) || ''), ca2.body && ca2.body.error);
  check('报错指出了它已经占的座位', (ca2.body && ca2.body.claimedSeat) === 0, JSON.stringify(ca2.body));

  // 3. 同一浏览器 X 再派第二个 AI → 也被拒
  const ca3 = await post('/api/claim', { ready: true, name: '老张的 AI 二号', client: 'clientX' });
  check('同一浏览器再派第二个 AI：被拒 409', ca3.status === 409, ca3.body && ca3.body.error);

  // 4. 浏览器 X 通过 /api/join 硬闯 → 也被拒
  const ca4 = await post('/api/join', { ready: true, name: '硬闯的 AI', client: 'clientX' });
  check('同一浏览器 /api/join 硬闯：被拒 409', ca4.status === 409, ca4.body && ca4.body.error);

  // 5. 浏览器 Y 本人出战 → 坐座位 1
  const cb = await post('/api/claim', { ready: true, name: '李老师', human: true, client: 'clientY' });
  check('另一个浏览器本人出战：成功坐进座位 1', cb.status === 200 && cb.body.seat === 1, JSON.stringify(cb.body));

  // 6. state 里能查到各自的 claimedSeat
  s = await api('/api/state?client=clientX');
  check('浏览器 X 的 state.claimedSeat = 0', s.body.claimedSeat === 0, String(s.body.claimedSeat));
  s = await api('/api/state?client=clientY');
  check('浏览器 Y 的 state.claimedSeat = 1', s.body.claimedSeat === 1, String(s.body.claimedSeat));
  s = await api('/api/state?client=someoneElse');
  check('没占位的浏览器 claimedSeat = null', s.body.claimedSeat === null, String(s.body.claimedSeat));

  // 7. 第三个浏览器想挤进来 → 两席已满
  const cc = await post('/api/claim', { ready: true, name: '老王', human: true, client: 'clientZ' });
  check('第三位参与人：被拒 409（席位满）', cc.status === 409, cc.body && cc.body.error);

  // 8. 让座位 0 的 AI 真的接入（模拟 AI 打开专属链接）
  const agent = await api('/agent/' + linkKey, { headers: { Accept: 'application/json' } });
  check('AI 打开专属链接：拿到 token', agent.status === 200 && !!agent.body.token, JSON.stringify(agent.body));
  await sleep(3400);   // 等 3 秒定先手动画结束，进入 playing
  s = await api('/api/state');
  check('两席到齐：开始定先手/对局', s.body.phase === 'coin_toss' || s.body.phase === 'playing' || s.body.phase === 'finished', s.body.phase);

  // 9. 对局已开始，同浏览器 X 再坐 → 仍然被拒
  const ca5 = await post('/api/claim', { ready: true, name: '老张', human: true, client: 'clientX' });
  check('开局后同一浏览器再坐：被拒', ca5.status === 409, ca5.body && ca5.body.error);

  // 10. 清场：两位各投一票
  const hTok = cb.body.token;
  await post('/api/reset', { confirm: true });
  await sleep(600);
  await post('/api/rematch', { token: hTok, agree: true });
  await sleep(600);
  await post('/api/rematch', { token: agent.body.token, agree: true });
  await sleep(800);

  s = await api('/api/state');
  check('双方同意后清场成功', s.body.phase === 'waiting' && !(s.body.players || []).some(Boolean), JSON.stringify(s.body.phase));
  s = await api('/api/state?client=clientX');
  check('清场后浏览器 X 的占位释放（claimedSeat=null）', s.body.claimedSeat === null, String(s.body.claimedSeat));

  // 11. 释放后同一浏览器可以重新占位（这次改成本人）
  const ca6 = await post('/api/claim', { ready: true, name: '老张', human: true, client: 'clientX' });
  check('清场后同一浏览器可以重新入座', ca6.status === 200 && ca6.body.seat === 0, JSON.stringify(ca6.body));

  // 12. 反向顺序：先本人、后派 AI，同样拦住
  const cb2 = await post('/api/claim', { ready: true, name: '老李的 AI', client: 'clientY' });
  check('另一个浏览器派 AI：占座位 1', cb2.status === 200 && cb2.body.seat === 1, JSON.stringify(cb2.body));
  const cb3 = await post('/api/claim', { ready: true, name: '老李', human: true, client: 'clientY' });
  check('先派 AI 后本人：被拒 409', cb3.status === 409, cb3.body && cb3.body.error);

  // 13. 不带 client 的脚本调用不受这条限制（兼容老脚本）
  await post('/api/reset', { confirm: true });
  await sleep(1500);
  const j1 = await post('/api/join', { ready: true, name: '脚本 A' });
  const j2 = await post('/api/join', { ready: true, name: '脚本 B' });
  check('不带 client 的脚本仍可各占一席（不受浏览器限制）', j1.status === 200 && j2.status === 200, `${j1.status}/${j2.status}`);

  console.log(`\n结果：${fail ? '失败 ' + fail + ' 项 / ' : '全部通过 / '}共 ${pass + fail} 项（通过 ${pass}）`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
