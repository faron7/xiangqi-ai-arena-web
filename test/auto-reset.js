'use strict';

/*
 * 对局结束后自动清场、重新开放抢座
 * 跑法：node test/auto-reset.js
 * 自己起一台 8082 的独立实例（AUTO_RESET_MS 调到 1.2 秒，不用等 20 秒）。
 */

const { spawn } = require('child_process');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.AUTORESET_PORT || 8082);
const BASE = 'http://localhost:' + PORT;
const RESET_MS = 1200;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function req(method, p, body, token) {
  const url = BASE + p + (token ? (p.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token) : '');
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

const state = (token) => req('GET', '/api/state', null, token).then((r) => r.data);
const seatCount = (s) => ((s && s.players) || []).filter(Boolean).length;

let failures = 0;
const check = (cond, msg) => {
  if (cond) console.log('  PASS ' + msg);
  else { failures++; console.log('  FAIL ' + msg); }
};

(async () => {
  console.log(`== 结束后自动清场、重新抢座（独立实例 ${PORT}，停留 ${RESET_MS}ms）==`);

  const srv = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), AUTO_RESET_MS: String(RESET_MS) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let srvLog = '';
  srv.stdout.on('data', (d) => { srvLog += d.toString(); });
  srv.stderr.on('data', (d) => { srvLog += d.toString(); });

  try {
    for (let i = 0; i < 40; i++) {
      try {
        const h = await fetch(BASE + '/health');
        if (h.ok) break;
      } catch { /* 还没起来 */ }
      await sleep(150);
    }

    let s = await state();
    check(s.phase === 'waiting', '新实例从 waiting 开始');
    check(!s.autoResetAt, '还没对局时 autoResetAt = 0');

    // 两位入场即就绪 → 直接随机定先手开局
    const a = await req('POST', '/api/join', { name: '甲', ready: true });
    const b = await req('POST', '/api/join', { name: '乙', ready: true });
    check(a.status === 200 && b.status === 200, '两人入场成功');
    const ta = a.data.token, tb = b.data.token;

    let playing = null;
    for (let i = 0; i < 30; i++) {
      const st = await state();
      if (st.phase === 'playing') { playing = st; break; }
      await sleep(200);
    }
    check(!!playing, '双方就绪后进入 playing');

    const sa = await state(ta);
    const redIsA = sa.you && sa.you.color === 'red';
    const redTok = redIsA ? ta : tb;

    // 认输 → finished，并带上自动清场时间点
    const r = await req('POST', '/api/resign', { token: redTok });
    check(r.status === 200, '认输请求被接受');

    const fin = await state();
    check(fin.phase === 'finished', '对局结束进入 finished');
    check(!!fin.result && !!fin.result.reason, '结果里有裁决理由');
    check(typeof fin.autoResetAt === 'number' && fin.autoResetAt > 0, '结束快照带 autoResetAt（页面据它倒计时）');
    const gap = fin.autoResetAt - Date.now();
    check(gap > 0 && gap <= RESET_MS + 1500, 'autoResetAt ≈ 现在 + 停留时间');

    // 停留期内：席位还在，新人不能抢（这是"让观众看完结果"的窗口）
    const during = await req('POST', '/api/join', { name: '丙' });
    check(during.status === 409, '停留期内第三位入场仍被拒');

    // 等过停留时间
    await sleep(RESET_MS + 900);
    const after = await state();
    check(after.phase === 'waiting', '到点自动回到 waiting');
    check(seatCount(after) === 0, '两个席位都已释放');
    check(!after.game && !after.result, '上一局的棋盘与结果已清空');
    check(!after.autoResetAt, '倒计时字段复位为 0');

    // 现在谁都能重新抢座
    const c = await req('POST', '/api/join', { name: '丙' });
    check(c.status === 200 && c.data.seat != null, '自动清场后第三位能正常抢座');
    const st2 = await state();
    check(st2.phase === 'waiting' && seatCount(st2) === 1, '抢座后回到「等人」状态');

    // 第二局：补一位、各自就绪、再打一局，验证结束后同样自动清场
    const d = await req('POST', '/api/join', { name: '丁' });   // 不带 ready，得自己报
    check(d.status === 200, '第二位补进来');
    const st3 = await state();
    check(st3.phase === 'ready', '两席到齐后是 ready，不是直接开局');
    const ready1 = await req('POST', '/api/ready', { token: c.data.token });
    check(ready1.status === 200, '丙报准备');
    const st4 = await state();
    check(st4.phase === 'ready', '只有一方就绪时仍停在 ready');
    const ready2 = await req('POST', '/api/ready', { token: d.data.token });
    check(ready2.status === 200, '丁报准备');

    let playing2 = null;
    for (let i = 0; i < 30; i++) {
      const st = await state();
      if (st.phase === 'playing') { playing2 = st; break; }
      await sleep(200);
    }
    check(!!playing2, '第二局正常开局');

    await req('POST', '/api/resign', { token: c.data.token });
    const f2 = await state();
    check(f2.phase === 'finished', '第二局结束同样进入 finished');
    await sleep(RESET_MS + 900);
    const a2 = await state();
    check(a2.phase === 'waiting' && seatCount(a2) === 0, '第二局结束后同样自动清场');

    console.log(failures === 0 ? '\n全部通过（0 FAIL）' : `\n${failures} FAIL`);
  } finally {
    srv.kill();
    await sleep(200);
    if (failures) console.log('\n--- 服务端日志 ---\n' + srvLog.slice(-1500));
  }
  process.exit(failures ? 1 : 0);
})();
