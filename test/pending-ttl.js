'use strict';

/*
 * 预订席读秒：派 AI 占下的席位有接入时限，到点没接入就把这一席放回内置电脑
 * 自己起一个服务实例，LINK_TTL_MS 缩到 1.5 秒；SWEEP_MS 故意设大（20 秒），
 * 这样能验证"到点就放"靠的是 1 秒一档的定时器，而不是那趟 15 秒的巡检
 * 跑法：node test/pending-ttl.js
 */

const path = require('path');
const { spawn } = require('child_process');

const PORT = Number(process.env.PORT || 8092);
const BASE = 'http://127.0.0.1:' + PORT;
const ROOT = path.join(__dirname, '..');
const TTL_MS = 1500;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
const check = (cond, msg, extra) => {
  if (cond) console.log('  PASS ' + msg);
  else { failures++; console.log('  FAIL ' + msg + (extra ? '  → ' + JSON.stringify(extra) : '')); }
};

async function req(method, p, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, ok: res.ok, data };
}

(async () => {
  const srv = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      RESTART_DELAY_MS: '0',
      DEMO_MOVE_MS: '400',
      DEMO_MOVE_JITTER: '0',
      LINK_TTL_MS: String(TTL_MS),   // 接入时限缩到 1.5 秒
      SWEEP_MS: '20000',             // 巡检故意拉长：验证不是靠它来放座位
    }),
    stdio: 'ignore',
  });

  try {
    for (let i = 0; i < 50; i++) {
      try { await req('GET', '/api/state'); break; } catch { await sleep(200); }
    }

    console.log('== 预订席读秒与到点释放 ==');

    console.log('\n[1] 派一个 AI：席位被预订，带到期时刻');
    const c = await req('POST', '/api/claim', { client: 'bTTL_A' });
    check(c.status === 200 && !!c.data.link, '拿到专属接入链接', c.data);
    check(typeof c.data.expiresAt === 'number' && c.data.expiresAt > Date.now(), '响应里带未来的 expiresAt');

    let st = (await req('GET', '/api/state')).data;
    const seat = c.data.seat;
    check(st.players[seat].status === 'reserved', '这一席此刻是「待接入」');
    check(st.players[seat].expiresAt === c.data.expiresAt, '快照里的 expiresAt 与申请时一致（页面据此读秒）');
    const key = c.data.link.split('/agent/')[1];
    check((await req('GET', '/api/state?client=bTTL_A')).data.players[seat].linkKey === key, '本人能取回 linkKey（随时重开二维码）');

    console.log('\n[2] 时限内：链接可用、席位还算被占');
    const agent = await req('GET', '/agent/' + key + '?prompt=1');
    check(agent.status === 200, '时限内 ?prompt=1 能取到说明');

    console.log('\n[3] 超过时限：这一席自动放回内置电脑');
    let freed = null;
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      st = (await req('GET', '/api/state')).data;
      if (st.players[seat].status !== 'reserved') { freed = st.players[seat]; break; }
    }
    check(!!freed, '预订被释放（不再 reserved）', st.players[seat]);
    check(!!freed && freed.status === 'active' && freed.auto, '这一席回到内置电脑', freed);
    check(!!freed && freed.name !== c.data.name, '电脑换回了自己的花名：' + (freed && freed.name));
    check(!!freed && freed.linkKey == null, '旧接入链接一并作废（linkKey 为空）');

    console.log('\n[4] 旧链接确实不能再用');
    const dead = await req('GET', '/agent/' + key);
    check(dead.status === 404, '用旧链接接入返回 404');

    console.log('\n[5] 放出来的席位可以重新申请');
    const again = await req('POST', '/api/claim', { client: 'bTTL_B' });
    check(again.status === 200 && again.data.ok, '新的浏览器能把这一席订下来', again.data);
    check(again.data.seat === seat, '订的正是刚放出来的那一席：' + again.data.seat);
  } finally {
    srv.kill();
  }

  console.log(failures === 0 ? '\n结果：全部通过' : '\n结果：' + failures + ' 项失败');
  process.exit(failures === 0 ? 0 : 1);
})();