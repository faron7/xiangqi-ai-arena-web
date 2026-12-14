/**
 * 造一个可视化验收场景：
 *   A 场景：两席到齐、都没点准备 → phase=ready（看准备条与「我准备好了」按钮）
 *   B 场景：双方就绪、走 6 手（含一次吃子）→ 对局中（看已丢的子 + 回放）
 * 打印两个浏览器标识和人的 token，供截图用。
 */
const BASE = process.env.BASE || 'http://localhost:8080';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(p, o) {
  const res = await fetch(BASE + p, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o || {}),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const state = async (q) => (await fetch(BASE + '/api/state' + (q || ''))).json();

async function main() {
  await post('/api/reset', { confirm: true });
  await sleep(1000);
  let s = await state();
  console.log('清场后 phase =', s.phase);

  // 一、准备阶段：两席到齐，谁都还没准备
  const a = await post('/api/claim', { name: '范老师', human: true, client: 'sceneA' });
  const b = await post('/api/claim', { name: '小李的 AI', client: 'sceneB' });
  if (a.status !== 200 || b.status !== 200) { console.log('申请失败', a, b); process.exit(1); }
  const key = String(b.body.link).split('/agent/')[1];
  const ag = await (await fetch(BASE + '/agent/' + key, { headers: { Accept: 'application/json' } })).json();

  await sleep(600);
  s = await state();
  console.log('两席到齐 phase =', s.phase, ' deadline =', s.deadline, ' ready =', JSON.stringify(s.ready));
  console.log('HUMAN_TOKEN=' + a.body.token);
  console.log('HUMAN_CLIENT=' + a.body.client);
  console.log('AI_TOKEN=' + ag.token);

  // 截 A 场景：http://localhost:8080/?still=1&c=sceneA&t=<HUMAN_TOKEN>
  await sleep(300);

  if (process.argv.includes('--stop-ready')) {
    console.log('（--stop-ready：停在准备阶段，不开局）');
    return;
  }

  // 二、两边都准备 → 开局
  await post('/api/ready', { client: 'sceneA' });
  await post('/api/ready', { token: ag.token });
  await sleep(3400);   // 等 3 秒定先手动画结束，进入 playing
  s = await state();
  console.log('双方准备后 phase =', s.phase);

  // 三、走几手（兵七进一 → 卒7进1 → 兵吃卒 → 卒3进1 → 兵继续 → …）
  const humanIsRed = (s.players || []).some((p) => p && p.name === '范老师' && p.color === 'red');
  const redTok = humanIsRed ? a.body.token : ag.token;
  const blackTok = humanIsRed ? ag.token : a.body.token;
  const seq = [['R', 'g3g4'], ['B', 'g6g5'], ['R', 'g4g5'], ['B', 'c6c5'], ['R', 'c3c4'], ['B', 'c5c4']];
  for (const [side, mv] of seq) {
    s = await state();
    if (s.phase !== 'playing') { await sleep(600); s = await state(); }
    const r = await post('/api/move', {
      token: side === 'R' ? redTok : blackTok, move: mv, moveNumber: s.moveNumber,
    });
    console.log(`  ${side} ${mv} →`, r.status, r.body.ok ? r.body.notation : r.body.error);
    await sleep(320);
  }

  s = await state();
  console.log('现在手数 =', (s.game && s.game.history.length) || 0, ' 已丢子 =', JSON.stringify(s.captured));
  console.log('截 B 场景用： http://localhost:8080/?still=1&c=sceneA&t=' + a.body.token + '&ply=3');
}

main().catch((e) => { console.error(e); process.exit(1); });
