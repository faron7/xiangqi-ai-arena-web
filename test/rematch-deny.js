/**
 * 重开一局：对手在页面弹框里连续拒绝 3 次后，发起人本局不能再申请重开。
 * 需服务已在 BASE 上运行，房间会被清空。
 */
const BASE = process.env.BASE || 'http://localhost:8080';
let pass = 0;
let fail = 0;

function check(name, cond, extra) {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? '  → ' + extra : ''}`); }
}

async function api(path, opts) {
  const res = await fetch(BASE + path, opts);
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  return { status: res.status, body };
}
const post = (p, o) => api(p, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(o || {}),
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function setupMatch() {
  const a = await post('/api/claim', { name: '甲的 AI', client: 'denyA' });
  const b = await post('/api/claim', { name: '乙', human: true, client: 'denyB' });
  const key = String(a.body.link).split('/agent/')[1];
  const agent = await api('/agent/' + key, { headers: { Accept: 'application/json' } });
  for (let i = 0; i < 60; i++) {
    const st = await api('/api/state');
    if (st.body.phase === 'playing') break;
    await sleep(200);
  }
  return { a, b, agent };
}

async function main() {
  console.log('=== 重开一局：连续三次被拒后禁止再申请 ===\n');

  await post('/api/reset', { confirm: true });
  await sleep(400);
  let s = await api('/api/state');
  if (!(s.body.autoSeats || []).length) { console.log('房间不是刚启动的样子，先重启服务'); process.exit(1); }

  const m = await setupMatch();
  check('两席到齐并开局', m.a.status === 200 && m.b.status === 200, `${m.a.status}/${m.b.status}`);

  // 连续三次：A 发起、B 拒绝
  for (let i = 1; i <= 3; i++) {
    const r = await post('/api/reset', { confirm: true, client: 'denyA' });
    check(`第 ${i} 次发起：挂起等待对手表态`, r.body.pending === true, JSON.stringify(r.body));
    const v = await post('/api/rematch', { client: 'denyB', agree: false });
    check(`第 ${i} 次拒绝：记到第 ${i} 次`, v.body.rejected === true && v.body.denyStreak === i,
      JSON.stringify(v.body));
    const stA = await api('/api/state?client=denyA');
    check(`第 ${i} 次拒绝后发起人看到 denied=${i}` + (i >= 3 ? '（已达上限 blocked）' : ''),
      stA.body.rematchBlock && stA.body.rematchBlock.denied === i && stA.body.rematchBlock.blocked === (i >= 3),
      JSON.stringify(stA.body.rematchBlock));
    check(`第 ${i} 次拒绝后对局继续（没清场）`, stA.body.phase !== 'waiting', stA.body.phase);
  }

  // 第四次：A 已被锁
  const r4 = await post('/api/reset', { confirm: true, client: 'denyA' });
  check('第四次发起：409 拒绝', r4.status === 409, JSON.stringify(r4.body));
  check('拒绝理由里带上限与次数', !!r4.body.error && r4.body.blocked === true && r4.body.denyCount === 3,
    JSON.stringify(r4.body));

  // 换一个人发起：自己的记账是独立的，不受对方被拒次数影响
  const rb = await post('/api/reset', { confirm: true, client: 'denyB' });
  check('对手发起：不因对方被锁而受影响', rb.body.pending === true, JSON.stringify(rb.body));
  const stB = await api('/api/state?client=denyB');
  check('对手自己的 denied 仍是 0', stB.body.rematchBlock && stB.body.rematchBlock.denied === 0,
    JSON.stringify(stB.body.rematchBlock));

  // 同意一次 → 房间重置，同时把"连续被拒"一并清空
  const vok = await post('/api/rematch', { client: 'denyA', agree: true });
  check('同意后房间立刻重置', vok.body.reset === true, JSON.stringify(vok.body));
  s = await api('/api/state');
  check('重开后直接开新局', s.body.phase !== 'waiting', s.body.phase);

  // 新一局：席位保留（甲AI / 乙 还在座），之前被锁的人可以重新申请
  s = await api('/api/state');
  check('新一局两席人马保留', (s.body.players || []).filter((p) => p && !p.auto).length === 2,
    JSON.stringify((s.body.players || []).map((p) => p && p.name)));
  const r5 = await post('/api/reset', { confirm: true, client: 'denyA' });
  check('新一局里重新允许申请重开（记账已清零）', r5.body.pending === true, JSON.stringify(r5.body));

  // 收尾：清场
  await post('/api/rematch', { client: 'denyB', agree: true });
  await sleep(300);

  console.log(`\n结果：${fail ? '失败 ' + fail + ' 项 / ' : '全部通过 / '}共 ${pass + fail} 项（通过 ${pass}）`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
