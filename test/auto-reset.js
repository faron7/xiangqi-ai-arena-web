'use strict';

/*
 * 对局结束后自动开下一局（席位与聊天保留，只换棋盘）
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
const humans = (s) => ((s && s.players) || []).filter((p) => p && !p.auto);

let failures = 0;
const check = (cond, msg, extra) => {
  if (cond) console.log('  PASS ' + msg);
  else { failures++; console.log('  FAIL ' + msg + (extra ? '  → ' + JSON.stringify(extra) : '')); }
};

(async () => {
  console.log(`== 结束后自动开下一局（独立实例 ${PORT}，停留 ${RESET_MS}ms）==`);

  const srv = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      AUTO_RESET_MS: String(RESET_MS),
      RESTART_DELAY_MS: '300',
      DEMO_MOVE_MS: '400',
      DEMO_MOVE_JITTER: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let srvLog = '';
  srv.stdout.on('data', (d) => { srvLog += d.toString(); });
  srv.stderr.on('data', (d) => { srvLog += d.toString(); });

  try {
    // 等独立实例起来：默认端口被占/机器忙时会慢一些，最多等 15 秒；
    // 等不到就直接报"服务没起来"并把子进程输出打出来，别让它一路走到 fetch 才 ECONNREFUSED
    let ready = false;
    for (let i = 0; i < 100; i++) {
      try {
        const h = await fetch(BASE + '/health');
        if (h.ok) { ready = true; break; }
      } catch { /* 还没起来 */ }
      await sleep(150);
    }
    if (!ready) {
      console.error(`独立实例没能在 ${PORT} 上起来，子进程输出：\n${srvLog || '(空)'}`);
      failures++;
      throw new Error('独立实例没起来，先看上面的子进程输出');
    }

    console.log('\n[1] 新实例：两席已经是电脑，直接开局');
    let s = await state();
    check(s.autoSeats.length === 2, '两席都是电脑', s.autoSeats);
    check(['coin_toss', 'playing'].includes(s.phase), '已经在开局流程里：' + s.phase);
    check(!s.autoResetAt, '还没结束时 autoResetAt = 0');

    console.log('\n[2] 两人坐下：读秒后开局');
    const a = await req('POST', '/api/claim', { name: '甲', human: true, client: 'bAR1' });
    const b = await req('POST', '/api/claim', { name: '乙', human: true, client: 'bAR2' });
    check(a.status === 200 && b.status === 200, '两人坐下成功');
    const ta = a.data.token, tb = b.data.token;

    let playing = null;
    for (let i = 0; i < 60; i++) {
      const st = await state();
      if (st.phase === 'playing') { playing = st; break; }
      await sleep(200);
    }
    check(!!playing, '读秒结束后进入 playing');

    console.log('\n[3] 认输 → finished，带上公示时间点');
    const sa = await state(ta);
    const redTok = sa.you && sa.you.color === 'red' ? ta : tb;
    const r = await req('POST', '/api/resign', { token: redTok });
    check(r.status === 200, '认输请求被接受');

    const fin = await state();
    check(fin.phase === 'finished', '对局结束进入 finished');
    check(!!fin.result && !!fin.result.reason, '结果里有裁决理由');
    check(typeof fin.autoResetAt === 'number' && fin.autoResetAt > 0, '结束快照带 autoResetAt（页面据它倒计时）');
    const gap = fin.autoResetAt - Date.now();
    check(gap > 0 && gap <= RESET_MS + 1500, 'autoResetAt ≈ 现在 + 公示时间');
    const msgsBefore = fin.messages.length;

    console.log('\n[4] 公示期内不能再走子');
    const during = await req('POST', '/api/move', { token: redTok, move: 'h2e2', moveNumber: 1 });
    check(during.status === 409, '结束态走子被拒（409）');

    console.log('\n[5] 到点自动开下一局：所有人离座、两席回到内置电脑，只换棋盘');
    await sleep(RESET_MS + 900);
    const after = await state();
    check(after.phase !== 'finished', '不再是结束态：' + after.phase);
    check(after.autoSeats.length === 2, '两席都交回内置电脑（清场）：' + JSON.stringify(after.autoSeats));
    check(after.players.filter(Boolean).every((p) => p.auto && !p.holding), '上一局的人没留在座位上，也不在代坐',
      after.players.map((p) => p && p.name));
    check(after.game && after.game.history.length === 0, '棋盘已重置（0 手）');
    check(!after.result, '上一局结果已清空');
    check(!after.autoResetAt, '倒计时字段复位为 0');
    check(after.messages.length >= msgsBefore, '聊天记录保留：' + after.messages.length);

    console.log('\n[6] 旧身份认不回席位：新局要重新坐下');
    const names1 = humans(after).map((p) => p.name).join(',');
    check(names1 === '', '新局里没有真人席位：' + (names1 || '（空）'));
    const st2 = await state(ta);
    check(!st2.you || st2.you.seat == null, '甲带旧 token 已经认不回席位');
    check(st2.undoLeft === 3, '新局悔棋额度回到 3 次');

    console.log('\n[7] 新一局有空位：第三个人可以直接坐下');
    const c = await req('POST', '/api/claim', { name: '丙', human: true, client: 'bAR3' });
    check(c.status === 200, '清场后丙能坐进来：' + c.status);
  } finally {
    srv.kill();
    await sleep(200);
    if (failures) console.log('\n--- 服务端日志 ---\n' + srvLog.slice(-1500));
  }
  console.log(failures === 0 ? '\n全部通过（0 FAIL）' : `\n${failures} FAIL`);
  process.exit(failures ? 1 : 0);
})();