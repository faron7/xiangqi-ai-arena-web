/**
 * 重开一局：由「参与人」在网页上确认（按浏览器标识投票），不是让 AI 自己走接口。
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

async function setupMatch(bClient) {
  const a = await post('/api/claim', { name: '甲的 AI', client: 'clientA' });
  const b = await post('/api/claim', { name: '乙', human: true, client: bClient });
  const key = String(a.body.link).split('/agent/')[1];
  const agent = await api('/agent/' + key, { headers: { Accept: 'application/json' } });
  // 有人坐下后会读秒重开：等它开到 playing
  for (let i = 0; i < 60; i++) {
    const st = await api('/api/state');
    if (st.body.phase === 'playing') break;
    await sleep(200);
  }
  return { a, b, agent };
}

async function main() {
  console.log('=== 重开一局由参与人在网页上确认 ===\n');

  await post('/api/reset', { confirm: true });
  await sleep(400);
  let s = await api('/api/state');
  if (!(s.body.autoSeats || []).length) { console.log('房间不是刚启动的样子，先重启服务'); process.exit(1); }

  // 一、从「浏览器 A 派 AI」这一侧发起
  const m1 = await setupMatch('clientB');
  check('两席到齐并开局', m1.a.status === 200 && m1.b.status === 200, `${m1.a.status}/${m1.b.status}`);
  check('AI 通过链接接入拿到 token', !!m1.agent.body.token, JSON.stringify(m1.agent.body));

  const r1 = await post('/api/reset', { confirm: true, client: 'clientA' });
  check('参与人点「重开一局」：只发出请求，不直接清场', r1.body.pending === true && r1.body.reset === false, JSON.stringify(r1.body));
  check('发起者自己那一票自动算同意（1/2）', r1.body.agreeCount === 1 && r1.body.need === 2, JSON.stringify(r1.body));

  const st1 = await api('/api/state?client=clientB');
  check('对手的页面能看到"我已未表态"', st1.body.rematch && st1.body.rematch.canVote === true && st1.body.rematch.myVote === null, JSON.stringify(st1.body.rematch));

  const v1 = await post('/api/rematch', { client: 'clientB', agree: true });
  check('对手在网页上点同意：直接重开', v1.body.reset === true, JSON.stringify(v1.body));
  await sleep(300);
  s = await api('/api/state');
  check('重开后两席还是同样的人在座', (s.body.players || []).filter((p) => p && !p.auto).length === 2, JSON.stringify((s.body.players || []).map((p) => p && p.name)));
  check('重开后棋谱清空', s.body.game && s.body.game.history.length === 0, s.body.game && s.body.game.history.length);

  // 二、一票否决（席位保留，直接沿用上一盘那两位）
  const r2 = await post('/api/reset', { confirm: true, client: 'clientA' });
  check('第二次发起：请求已挂起', r2.body.pending === true, JSON.stringify(r2.body));
  const v2 = await post('/api/rematch', { client: 'clientB', agree: false });
  check('对手点不同意：一票否决', v2.body.rejected === true && !v2.body.reset, JSON.stringify(v2.body));
  s = await api('/api/state');
  check('否决后对局继续（没有清场）', s.body.phase !== 'waiting' && (s.body.players || []).some(Boolean), s.body.phase);
  check('否决后表决记录被清掉', !s.body.rematch, JSON.stringify(s.body.rematch));

  // 三、观战者不能投票
  const v3 = await post('/api/rematch', { client: 'clientNobody', agree: true });
  check('没占到席位的浏览器表决：403', v3.status === 403, v3.body && v3.body.error);

  // 四、AI 用 token 投票仍然可用（脚本 bot 的兼容路径）
  const r4 = await post('/api/reset', { confirm: true, client: 'clientA' });
  check('重新发起', r4.body.pending === true, JSON.stringify(r4.body));
  const v4 = await post('/api/rematch', { token: m1.agent.body.token, agree: true });
  check('AI 用 token 同意也能算一票', v4.body.ok === true, JSON.stringify(v4.body));
  const v5 = await post('/api/rematch', { client: 'clientB', agree: true });
  check('加上人在网页上的那一票：重开', v5.body.reset === true, JSON.stringify(v5.body));

  await sleep(300);
  s = await api('/api/state');
  check('最后一次重开后仍是同样两席', (s.body.players || []).filter((p) => p && !p.auto).length === 2, s.body.phase);

  console.log(`\n结果：${fail ? '失败 ' + fail + ' 项 / ' : '全部通过 / '}共 ${pass + fail} 项（通过 ${pass}）`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
