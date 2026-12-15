'use strict';

/*
 * 内置自动对弈：不接任何 AI，服务端自己把两边下起来
 * 跑法：node test/demo-play.js
 * 自己起一台 8083 的独立实例（DEMO_MOVE_MS 调快，COIN_DELAY_MS 调短，几十秒能下完一盘）。
 */

const { spawn } = require('child_process');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.DEMO_PORT || 8083);
const BASE = 'http://localhost:' + PORT;
const MOVE_MS = 60;
const COIN_MS = 300;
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

let failures = 0;
const check = (cond, msg) => {
  if (cond) console.log('  PASS ' + msg);
  else { failures++; console.log('  FAIL ' + msg); }
};

(async () => {
  console.log(`== 内置自动对弈（独立实例 ${PORT}，每步 ${MOVE_MS}ms）==`);

  const srv = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), DEMO_MOVE_MS: String(MOVE_MS), DEMO_MOVE_JITTER: '0', COIN_DELAY_MS: String(COIN_MS), AUTO_RESET_MS: '2500' },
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
    check(!s.demo, '还没开自动对弈时 demo 为空');

    // 两个内置电脑入场：没有任何外部 AI 进程，只有这一个服务实例
    const r = await req('POST', '/api/demo', { confirm: true });
    check(r.status === 200 && r.data.ok === true, 'POST /api/demo 开始自动对弈');
    check(Array.isArray(r.data.players) && r.data.players.length === 2, '返回两位内置电脑的名字');

    s = await state();
    check(s.phase === 'coin_toss' || s.phase === 'playing', '立刻进入定先手 / 对局中');
    check(!!s.demo, 'state.demo 非空（页面据此把按钮变成「自动对弈中」）');
    const names = s.players.filter(Boolean).map((p) => p.name);
    check(names.length === 2 && names[0] === '电脑·甲' && names[1] === '电脑·乙', '两席是「电脑·甲 / 电脑·乙」');
    check(s.players.every((p) => p && p.human === false && p.demo === true), '两席都标记为内置电脑（human=false, demo=true）');

    // 两席都被占用：人和外部 AI 都插不进来
    const claim = await req('POST', '/api/claim', { name: '想插一脚', human: true, client: 'demoX' });
    check(claim.status === 409, '自动对弈期间真人抢座被拒 409');
    const join = await req('POST', '/api/join', { name: '外面的 AI' });
    check(join.status === 409, '自动对弈期间外部 AI 入场被拒 409');

    // 等它自己走起来
    let moved = null;
    for (let i = 0; i < 60; i++) {
      const st = await state();
      if (st.game && st.game.history && st.game.history.length >= 6) { moved = st; break; }
      await sleep(150);
    }
    check(!!moved, '没有任何外部驱动，棋自己走到 6 手以上');
    if (moved) {
      check(moved.phase === 'playing' || moved.phase === 'finished', '走在对局状态里');
      check(moved.game.history.every((h) => h.notation && h.iccs), '每手都有记谱与 ICCS');
      check(moved.moveNumber === moved.game.history.length + 1 || moved.phase === 'finished', 'moveNumber 与棋谱手数对得上');
    }

    // 对局中不能重复开一局
    const again = await req('POST', '/api/demo', { confirm: true });
    check(again.status === 409, '对局进行中再点自动对弈被拒 409');

    // 下到结束（DEMO_MOVE_MS=60 时一盘最多几十秒）
    let fin = null;
    for (let i = 0; i < 600; i++) {
      const st = await state();
      if (st.phase === 'finished') { fin = st; break; }
      await sleep(100);
    }
    check(!!fin, '自己下到分出胜负');
    if (fin) {
      check(!!fin.result && !!fin.result.type, '结果里带 type / reason');
      check(fin.result.type !== 'timeout', '不是靠超时收场（每步 60ms 也来得及走）');
      check(!!fin.autoResetAt, '结束后照常进入自动清场倒计时');
    }

    // 等自动清场
    const waitMs = (fin && fin.autoResetAt ? Math.max(0, fin.autoResetAt - Date.now()) : 0) + 900;
    await sleep(Math.min(waitMs, 40000));
    const after = await state();
    check(after.phase === 'waiting', '到点自动清场回到 waiting');
    check(!after.demo, '清场后 demo 复位（可以再点一次自动对弈）');
    check(after.players.filter(Boolean).length === 0, '两位内置电脑的席位已释放');

    const second = await req('POST', '/api/demo', { confirm: true });
    check(second.status === 200, '清场后能立刻再开一盘自动对弈');

    // 收尾：停掉这盘，回到干净的空房
    const stop = await req('POST', '/api/demo', { stop: true });
    check(stop.status === 200 && stop.data.phase === 'waiting', 'stop:true 能收掉自动对弈、回到空房');

    console.log(failures === 0 ? '\n全部通过（0 FAIL）' : `\n${failures} FAIL`);
  } finally {
    srv.kill();
    await sleep(200);
    if (failures) console.log('\n--- 服务端日志 ---\n' + srvLog.slice(-2000));
  }
  process.exit(failures ? 1 : 0);
})();