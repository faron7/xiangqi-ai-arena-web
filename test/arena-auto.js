'use strict';

/*
 * 0 人自动对弈：没人坐的时候，两席内置电脑自己下
 * 自己是服务端（每步几百毫秒，跑一次看到十几手）
 * 跑法：node test/arena-auto.js
 */

const path = require('path');
const { spawn } = require('child_process');

const PORT = Number(process.env.PORT || 8083);
const BASE = 'http://127.0.0.1:' + PORT;
const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
const check = (cond, msg, extra) => {
  if (cond) console.log('  PASS ' + msg);
  else { failures++; console.log('  FAIL ' + msg + (extra ? '  → ' + JSON.stringify(extra) : '')); }
};

async function getState() {
  const res = await fetch(BASE + '/api/state');
  return res.json();
}
async function post(p, body) {
  const res = await fetch(BASE + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

(async () => {
  const srv = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      DEMO_MOVE_MS: '300',
      DEMO_MOVE_JITTER: '0',
      DEMO_CHAT_RATE: '0.9',
      RESTART_DELAY_MS: '800',
    }),
    stdio: 'ignore',
  });

  try {
    for (let i = 0; i < 50; i++) {
      try { await getState(); break; } catch { await sleep(200); }
    }

    console.log('== 0 人常驻托管：电脑一 vs 电脑二 ==');

    console.log('\n[1] 冷启动就有人（电脑）在座');
    let st = await getState();
    check(st.autoSeats.length === 2, '两席都是内置电脑', st.autoSeats);
    check(st.players.every((p) => p && p.auto && !p.human), '两席都标了 auto 而不是 human');
    const names = st.players.map((p) => p && p.name);
    check(names[0] !== names[1], '两个电脑不重名：' + names.join(' vs '));
    const POOL = ['让三子', '一子定', '棋半仙', '悔棋王', '满盘红', '步步赢', '常胜将', '楚河钓叟', '九宫散人', '枰边老客', '炮镇中宫'];
    check(names.every((n) => POOL.includes(n)), '名字都取自花名池');

    console.log('\n[2] 不用任何外部 AI，电脑自己会走子');
    let guard = 0;
    while (st.phase !== 'playing' && guard++ < 40) { await sleep(250); st = await getState(); }
    check(st.phase === 'playing', '定完先手进入对局：' + st.phase);
    const h0 = st.game.history.length;
    await sleep(4000);
    st = await getState();
    const h1 = st.game.history.length;
    check(h1 > h0, `棋谱在长：${h0} → ${h1} 手`);
    check(h1 >= 4, '4 秒内至少走了 4 手（每步 300ms）');

    console.log('\n[3] 电脑之间也会说话（观众看得有趣）');
    guard = 0;
    while (st.messages.length < 2 && guard++ < 40) { await sleep(400); st = await getState(); }
    check(st.messages.length >= 2, '对话至少两条：' + st.messages.length);
    check(st.messages.every((m) => m.human === false), '这些是电脑说的（human:false）');
    const texts = st.messages.map((m) => m.text);
    check(new Set(texts).size === texts.length, '没有复读机：每条都不一样');

    console.log('\n[4] 走子节奏在 2-5 秒量级（这里调快到 300ms）');
    const t0 = Date.now();
    const before = (await getState()).game.history.length;
    let after = before;
    while (after <= before && Date.now() - t0 < 5000) { await sleep(100); after = (await getState()).game.history.length; }
    const cost = Date.now() - t0;
    check(after > before, '又走了一手');
    check(cost < 3000, '一步耗时 ' + cost + 'ms（生产默认 2-5 秒，测试里调快了）');

    console.log('\n[5] 旧的「自动对弈」接口已下线');
    const old = await post('/api/demo', { confirm: true });
    check(old.status === 410, 'POST /api/demo 返回 410', old.status);
    check(/410|常驻|托管/.test((old.data && old.data.error) || ''), '提示改成了常驻托管：' + (old.data && old.data.error));
    const oldPage = await getState();
    check(!('demo' in oldPage), '状态里不再有 demo 字段');

    console.log('\n[6] 有人坐下，电脑立刻配合');
    const me = await post('/api/claim', { name: '看棋的', human: true, client: 'bAUTO_ME' });
    check(me.status === 200 && me.data.ok, '坐下成功');
    st = await getState();
    check(st.phase === 'restarting', '有人坐下就进读秒重开');
    check(st.autoSeats.length === 1, '一席继续由电脑补位', st.autoSeats);
  } finally {
    srv.kill();
  }

  console.log(failures === 0 ? '\n结果：全部通过' : `\n结果：${failures} 项失败`);
  process.exit(failures ? 1 : 0);
})();