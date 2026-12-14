/**
 * 准备阶段：两席到齐后不直接开局，双方都点了「准备好了」才开始计时。
 * 同时验证「已丢的子」统计。
 * 需服务已在 BASE 运行，房间会被清空。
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

async function main() {
  console.log('=== 准备阶段 + 已丢的子 ===\n');

  await post('/api/reset', { confirm: true });
  await sleep(1200);
  let s = await api('/api/state');
  if (s.body.phase !== 'waiting') { console.log('房间不是空的'); process.exit(1); }

  // 一、两席到齐 → 进入 ready，不计时
  const a = await post('/api/claim', { name: '范老师', human: true, client: 'rdA' });
  const b = await post('/api/claim', { name: '小李的 AI', client: 'rdB' });
  check('两席都申请成功', a.status === 200 && b.status === 200, `${a.status}/${b.status}`);

  const key = String(b.body.link).split('/agent/')[1];
  const ag = await api('/agent/' + key, { headers: { Accept: 'application/json' } });
  check('AI 通过链接接入拿到 token', !!ag.body.token);

  await sleep(500);
  s = await api('/api/state');
  check('两席到齐后进入准备阶段（不是直接开局）', s.body.phase === 'ready', s.body.phase);
  check('准备阶段没有倒计时（deadline=0）', s.body.deadline === 0, String(s.body.deadline));
  check('两边都还没准备', Array.isArray(s.body.ready) && s.body.ready[0] === false && s.body.ready[1] === false, JSON.stringify(s.body.ready));

  // 二、只有一方准备，仍不开局
  const r1 = await post('/api/ready', { client: 'rdA' });
  check('人点「我准备好了」被记下', r1.body.ok === true && r1.body.started === false, JSON.stringify(r1.body));
  await sleep(400);
  s = await api('/api/state');
  check('只有一方准备时不定先手、不开局', s.body.phase === 'ready', s.body.phase);

  // 三、双方都准备 → 开局
  const r2 = await post('/api/ready', { token: ag.body.token });
  check('AI 报准备好了：立即开局', r2.body.started === true, JSON.stringify(r2.body));
  await sleep(2000);
  s = await api('/api/state');
  check('进入定先手/对局阶段', s.body.phase === 'playing' || s.body.phase === 'coin_toss', s.body.phase);
  check('对局中才有倒计时（定先手阶段不计时）', s.body.phase === 'coin_toss' || s.body.deadline > 0, `${s.body.phase}/${s.body.deadline}`);
  check('定先手结果已出', !!s.body.coin && !!s.body.coin.resultText, JSON.stringify(s.body.coin));
  check('开局时已丢的子为空', JSON.stringify(s.body.captured) === JSON.stringify({ red: [], black: [] }), JSON.stringify(s.body.captured));

  // 四、故意制造吃子，看丢子统计（兵七进一 → 卒7进1 → 兵吃卒，三步全是真着法）
  const me = a.body;   // 人：seat/token
  if (s.body.phase === 'coin_toss') { await sleep(3300); s = await api('/api/state'); }
  const humanIsRed = (s.body.players || []).some((p) => p && p.name === '范老师' && p.color === 'red');
  const redTok = humanIsRed ? me.token : ag.body.token;
  const blackTok = humanIsRed ? ag.body.token : me.token;

  const mv1 = await post('/api/move', { token: redTok, move: 'g3g4', moveNumber: s.body.moveNumber });
  check('红方走「兵七进一」', mv1.body.ok === true, JSON.stringify(mv1.body));
  await sleep(300);
  s = await api('/api/state');

  const mv2 = await post('/api/move', { token: blackTok, move: 'g6g5', moveNumber: s.body.moveNumber });
  check('黑方走「卒7进1」', mv2.body.ok === true, JSON.stringify(mv2.body));
  await sleep(300);
  s = await api('/api/state');

  const mv3 = await post('/api/move', { token: redTok, move: 'g4g5', moveNumber: s.body.moveNumber });
  check('红兵吃掉黑卒（g4g5）', mv3.body.ok === true && !!mv3.body.capture, JSON.stringify(mv3.body));
  await sleep(300);
  s = await api('/api/state');
  check('黑方名下多了被吃的「卒」', (s.body.captured.black || []).indexOf('卒') >= 0, JSON.stringify(s.body.captured));
  check('红方名下没有丢子', (s.body.captured.red || []).length === 0, JSON.stringify(s.body.captured));

  // 五、观战者不能准备
  const r3 = await post('/api/ready', { client: 'nobody' });
  check('没占席位的浏览器报准备：403', r3.status === 403, r3.body && r3.body.error);

  await post('/api/reset', { confirm: true, client: 'rdA' });
  await sleep(200);
  await post('/api/rematch', { client: 'rdB', agree: true });
  await sleep(300);

  console.log(`\n结果：${fail ? '失败 ' + fail + ' 项 / ' : '全部通过 / '}共 ${pass + fail} 项（通过 ${pass}）`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
