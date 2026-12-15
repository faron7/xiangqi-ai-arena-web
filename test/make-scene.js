/**
 * 造一个可视化验收场景（截图 / 手工验收用）
 *   1) 人坐下 → 读秒中（看弹层与「N 秒后开局」）
 *   2) 读完秒开局，走几手（对手是内置电脑，会自己应手）→ 对局中（看已丢的子 + 回放）
 * 打印浏览器标识和人的 token，供截图用。
 * 需要服务已启动；想拍读秒就把 RESTART_DELAY_MS 调大一点（默认 5000 就够用）。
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

async function waitPlaying(tries = 80) {
  for (let i = 0; i < tries; i++) {
    const s = await state();
    if (s.phase === 'playing') return s;
    await sleep(250);
  }
  return state();
}

async function main() {
  await post('/api/reset', { confirm: true });
  await sleep(500);

  // 一、一个真人坐下，另一席留给内置电脑
  const a = await post('/api/claim', { name: '范老师', human: true, client: 'sceneA' });
  if (a.status !== 200) { console.log('申请失败', a); process.exit(1); }
  let s = await state();
  console.log('人已坐下 phase =', s.phase, ' restart =', JSON.stringify(s.restart));
  console.log('HUMAN_TOKEN=' + a.body.token);
  console.log('HUMAN_CLIENT=sceneA');
  console.log('截「读秒」场景： http://localhost:8080/?still=1&c=sceneA&t=' + a.body.token);

  // 二、等读秒结束，走几手
  const seq = ['g3g4', 'c3c4', 'g4g5', 'c4c5'];
  for (const mv of seq) {
    s = await waitPlaying();
    if (s.phase !== 'playing') { console.log('没等到开局，phase =', s.phase); break; }
    if (!s.you || !s.you.isYourTurn) { await sleep(1200); continue; }
    const r = await post('/api/move', { token: a.body.token, move: mv, moveNumber: s.moveNumber });
    console.log(`  ${mv} →`, r.status, r.body.ok ? r.body.notation : r.body.error);
    await sleep(900);
  }

  s = await state();
  console.log('现在手数 =', (s.game && s.game.history.length) || 0, ' 已丢子 =', JSON.stringify(s.captured));
  console.log('截「对局中 / 回放」场景： http://localhost:8080/?still=1&c=sceneA&t=' + a.body.token);
}

main().catch((e) => { console.error(e); process.exit(1); });