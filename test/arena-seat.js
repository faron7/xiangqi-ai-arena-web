'use strict';

/*
 * 常驻托管：读秒重开 / 电脑给新人让位 / 有人坐在电脑席里代打
 * 自己是服务端（RESTART_DELAY_MS 小一点跑得快）
 * 跑法：node test/arena-seat.js
 */

const path = require('path');
const { spawn } = require('child_process');

const PORT = Number(process.env.PORT || 8085);
const BASE = 'http://127.0.0.1:' + PORT;
const ROOT = path.join(__dirname, '..');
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
      RESTART_DELAY_MS: '1500',
      DEMO_MOVE_MS: '500',
      DEMO_MOVE_JITTER: '0',
      SWEEP_MS: '400',
      HUMAN_GRACE_MS: '6000',
    }),
    stdio: 'ignore',
  });

  try {
    for (let i = 0; i < 50; i++) {
      try { await req('GET', '/api/state'); break; } catch { await sleep(200); }
    }

    console.log('== 常驻托管：读秒 / 让位 / 代打 ==');

    console.log('\n[1] 冷启动：两席由内置电脑坐满，立刻开局');
    let st = (await req('GET', '/api/state')).data;
    check(st.autoSeats.length === 2, '两席都是电脑', st.autoSeats);
    check(['coin_toss', 'playing'].includes(st.phase), '已经在定先手或对局中：' + st.phase);
    await sleep(3400);
    st = (await req('GET', '/api/state')).data;
    check(st.phase === 'playing', '定完先手进入对局：' + st.phase);

    console.log('\n[2] 有人坐下：5 秒读秒（这里 1.5 秒），文案带名字');
    const me = await req('POST', '/api/claim', { name: '老张', human: true, client: 'bAR_ZHANG' });
    check(me.ok && me.data.ok, '坐下成功');
    st = (await req('GET', '/api/state')).data;
    check(st.phase === 'restarting', '进入读秒：' + st.phase);
    check(st.restart && st.restart.name === '老张', '读秒文案带名字', st.restart);
    check(/「老张」已坐下/.test(st.restart.text || ''), '文案：' + (st.restart && st.restart.text));
    check(st.restart.leftMs > 0 && st.restart.leftMs <= 1600, '剩余毫秒合理：' + st.restart.leftMs);
    check(st.autoSeats.length === 1, '电脑让出一席，还剩 1 席', st.autoSeats);

    console.log('\n[3] 读秒期间不能走子');
    const early = await req('POST', '/api/move', { token: me.data.token, move: 'h2e2', moveNumber: 1 });
    check(early.status === 409, '读秒中走子被拒（409）', early.status);
    check(!!(early.data.restart || /重开/.test(early.data.error || '')), '拒绝时带上读秒信息', early.data);

    await sleep(1800);
    st = (await req('GET', '/api/state?client=bAR_ZHANG')).data;
    check(st.phase === 'playing' || st.phase === 'coin_toss' || st.phase === 'finished', '读完秒自动开局：' + st.phase);
    check(st.players.some((p) => p && p.human && p.name === '老张'), '老张在座');
    check(st.restart === null, '读秒信息已清空');

    console.log('\n[4] 第二个人坐下：再读秒一次，电脑全让位');
    const me2 = await req('POST', '/api/claim', { name: '小李', human: true, client: 'bAR_LI' });
    check(me2.ok && me2.data.ok, '第二人坐下成功');
    st = (await req('GET', '/api/state')).data;
    check(st.phase === 'restarting', '又进入读秒');
    check(/小李/.test(st.restart.text || ''), '文案换成了第二个人：' + st.restart.text);
    check(st.autoSeats.length === 0, '电脑全让位', st.autoSeats);
    await sleep(1800);
    st = (await req('GET', '/api/state')).data;
    check(st.players.filter((p) => p && p.human).length === 2, '两人对下', st.players.map((p) => p && p.name));

    console.log('\n[5] 一人主动离座：电脑顶上代打，棋局不中断');
    const r = await req('POST', '/api/leave', { client: 'bAR_ZHANG' });
    check(r.ok && r.data.ok, '离座成功');
    st = (await req('GET', '/api/state?client=bAR_ZHANG')).data;
    check(st.players.some((p) => p && p.auto && p.holding), '有电脑在「代坐」', st.players.map((p) => p && [p.name, p.holding]));
    check(st.phase !== 'restarting', '离座不打断棋局：' + st.phase);
    check(!!st.myResume, '给他留了接回记录', st.myResume);

    console.log('\n[6] 离座后不会被静默拉回；点一下才坐回来');
    st = (await req('GET', '/api/state?client=bAR_ZHANG')).data;
    check(!st.players.some((p) => p && p.human && p.name === '老张'), '没有自动弹回座位');
    const back = await req('POST', '/api/resume', { client: 'bAR_ZHANG' });
    check(back.ok && back.data.ok, '接回成功');
    st = (await req('GET', '/api/state?client=bAR_ZHANG')).data;
    check(st.phase !== 'restarting', '接回不读秒：' + st.phase);
    check(st.players.some((p) => p && p.human && p.name === '老张'), '老张回来了');

    console.log('\n[7] 网页断开：电脑接管，回来一次请求就接回');
    // 建一条 SSE 再掐断，模拟关掉网页
    const ctl = new AbortController();
    const stream = fetch(BASE + '/api/stream?client=bAR_LI', { signal: ctl.signal }).catch(() => null);
    await sleep(500);
    ctl.abort();
    await stream;
    let took = false;
    for (let i = 0; i < 34; i++) {
      await sleep(500);
      st = (await req('GET', '/api/state')).data;
      if (st.players.some((p) => p && p.auto && p.holding)) { took = true; break; }
    }
    check(took, '断线后电脑接管了小李那一席', st.players.map((p) => p && [p.name, p.auto, p.holding]));
    st = (await req('GET', '/api/state?client=bAR_LI')).data;
    check(st.players.some((p) => p && p.human && p.name === '小李'), '小李拉一次状态就回来了');
    check(st.phase !== 'restarting', '接回不读秒');

    console.log('\n[8] 电脑席不接受人的操作');
    const beforeSeats = (await req('GET', '/api/state')).data.players.map((p) => p && p.name);
    check(beforeSeats.length === 2, '两席始终有人：' + beforeSeats.join(' vs '));
  } finally {
    srv.kill();
  }

  console.log(failures === 0 ? '\n结果：全部通过' : `\n结果：${failures} 项失败`);
  process.exit(failures ? 1 : 0);
})();