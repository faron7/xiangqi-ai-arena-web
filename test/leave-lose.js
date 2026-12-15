/**
 * 离开判负 + 每局清场：
 * 1) 两人对弈，一个人离开超过 LEAVE_LOSE_MS 没回来 → 判他负、棋局收尾
 * 2) 两个人都离开 → 判"先离开的那个人"负
 * 3) 一局结束后开新局时，人 / AI 全部离座，两席交回内置电脑
 * 自己起一台独立实例（默认 8091），把判负阈值调到 1.2 秒、巡检 0.3 秒，不用真等 5 分钟。
 */
'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.LEAVE_TEST_PORT || 8091);
const BASE = 'http://localhost:' + PORT;
const LOSE_MS = 1200;
const RESET_MS = 800;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
function check(cond, msg, extra) {
  if (cond) console.log('  PASS ' + msg);
  else { failures++; console.log('  FAIL ' + msg + (extra === undefined ? '' : '  ' + JSON.stringify(extra))); }
}

async function req(method, p, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

const state = () => req('GET', '/api/state').then((r) => r.data);

/** 等到条件成立（最多 n 次 × 200ms），返回最后一次状态 */
async function until(fn, tries, label) {
  let s = null;
  for (let i = 0; i < (tries || 60); i++) {
    s = await state();
    if (fn(s)) return s;
    await sleep(200);
  }
  console.log('  （等待超时：' + label + '）');
  return s;
}

(async () => {
  const srv = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      LEAVE_LOSE_MS: String(LOSE_MS),
      SWEEP_MS: '300',
      AUTO_RESET_MS: String(RESET_MS),
      RESTART_DELAY_MS: '0',
      COIN_DELAY_MS: '0',
      DEMO_MOVE_MS: '400',
      DEMO_MOVE_JITTER: '0',
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let srvLog = '';
  srv.stdout.on('data', (d) => { srvLog += d.toString(); });
  srv.stderr.on('data', (d) => { srvLog += d.toString(); });

  try {
    let ready = false;
    for (let i = 0; i < 100; i++) {
      try { if ((await fetch(BASE + '/health')).ok) { ready = true; break; } } catch { /* 还没起来 */ }
      await sleep(150);
    }
    if (!ready) throw new Error('实例没起来：\n' + srvLog);

    console.log('\n[1] 两人坐下，进对局');
    const a = await req('POST', '/api/claim', { name: '甲', human: true, client: 'bLL1' });
    const b = await req('POST', '/api/claim', { name: '乙', human: true, client: 'bLL2' });
    check(a.status === 200 && b.status === 200, '两人都坐下了');
    let s = await until((x) => x.phase === 'playing', 60, '进入对局');
    check(s.phase === 'playing', '对局开始：' + s.phase);

    console.log('\n[2] 甲离开：超过阈值就判甲负');
    const leaveA = await req('POST', '/api/leave', { client: 'bLL1' });
    check(leaveA.status === 200, '甲离座成功');
    s = await state();
    check(!!(s.players[a.data.seat] && s.players[a.data.seat].holding), '甲的席位变成电脑代坐');
    check(s.players[a.data.seat].leftAt > 0, '记下了离开时刻 leftAt');

    s = await until((x) => x.phase === 'finished', 40, '判负收尾');
    check(s.phase === 'finished', '离开超时后对局收尾：' + s.phase);
    check(s.result && s.result.type === 'leave', '结束原因 type=leave：' + JSON.stringify(s.result && s.result.type));
    check(s.result && /判负/.test(s.result.reason || ''), '文案写了判负：' + (s.result && s.result.reason));
    check(s.result && s.result.winner === b.data.color || s.result.winner === 'black' || s.result.winner === 'red',
      '给出赢家：' + (s.result && s.result.winner));

    console.log('\n[3] 一局结束开新局：所有人都离座，两席交回电脑');
    s = await until((x) => x.phase !== 'finished' && x.autoSeats.length === 2, 40, '清场开新局');
    check(s.autoSeats.length === 2, '新一局两席都是内置电脑：' + JSON.stringify(s.autoSeats));
    check(s.players.filter(Boolean).every((p) => p.auto && !p.holding), '原来的甲、乙都没留在座位上（也不在代坐）');
    const backA = await req('GET', '/api/state?client=bLL1');
    check(backA.status === 200, '旧身份还能查状态，但已经不占席了');

    console.log('\n[4] 两人都离开：判先离开的那个人负');
    const c = await req('POST', '/api/claim', { name: '丙', human: true, client: 'bLL3' });
    const d = await req('POST', '/api/claim', { name: '丁', human: true, client: 'bLL4' });
    check(c.status === 200 && d.status === 200, '丙、丁坐下');
    s = await until((x) => x.phase === 'playing', 60, '进入对局');
    check(s.phase === 'playing', '对局开始：' + s.phase);
    await req('POST', '/api/leave', { client: 'bLL3' });      // 丙先走
    await sleep(400);
    await req('POST', '/api/leave', { client: 'bLL4' });      // 丁后走
    s = await until((x) => x.phase === 'finished', 40, '判先走的负');
    check(s.phase === 'finished', '两人都走了也能收尾：' + s.phase);
    check(s.result && /最先离开/.test(s.result.reason || ''), '文案说明是先离开的一方：' + (s.result && s.result.reason));
    check(s.result && s.result.reason.includes('丙'), '判的是先走的丙：' + (s.result && s.result.reason));
  } finally {
    srv.kill();
    await sleep(200);
    if (failures) console.log('\n--- 服务端日志（末段）---\n' + srvLog.slice(-2000));
  }

  console.log(failures === 0 ? '\n结果：全部通过' : '\n结果：' + failures + ' 项失败');
  process.exit(failures === 0 ? 0 : 1);
})();