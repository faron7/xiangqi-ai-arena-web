'use strict';

/*
 * 代坐保留期（离座后的 10 分钟/可配）：这一席别人不能抢、过期后自动放开
 * 自己是服务端，RESUME_TTL_MS 调小到 1.5 秒，几秒就能跑完
 * 跑法：node test/resume-hold.js
 */

const path = require('path');
const { spawn } = require('child_process');

const PORT = Number(process.env.PORT || 8088);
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
      RESTART_DELAY_MS: '0',
      DEMO_MOVE_MS: '400',
      DEMO_MOVE_JITTER: '0',
      SWEEP_MS: '300',
      RESUME_TTL_MS: '1500',     // 保留期缩到 1.5 秒：过期放开这件事才测得出来
    }),
    stdio: 'ignore',
  });

  try {
    for (let i = 0; i < 50; i++) {
      try { await req('GET', '/api/state'); break; } catch { await sleep(200); }
    }

    console.log('== 代坐保留期 ==');

    console.log('\n[1] 两个人坐下');
    const a = await req('POST', '/api/claim', { name: '老张', human: true, client: 'bHOLD_A' });
    const b = await req('POST', '/api/claim', { name: '小李', human: true, client: 'bHOLD_B' });
    check(a.status === 200 && b.status === 200, '两人都坐下了');
    await sleep(500);

    console.log('\n[2] 两人都离座：两席都是「代坐」，保留期内别人抢不走');
    await req('POST', '/api/leave', { client: 'bHOLD_A' });
    await req('POST', '/api/leave', { client: 'bHOLD_B' });
    await sleep(300);
    let st = (await req('GET', '/api/state')).data;
    check(st.players.filter(Boolean).every((p) => p.auto && p.holding), '两席都在代坐', st.players.map((p) => p && [p.name, p.holding]));

    const steal = await req('POST', '/api/claim', { name: '插队的', human: true, client: 'bHOLD_C' });
    check(steal.status === 409, '保留期内新人坐不进来（409）', steal.data);

    console.log('\n[3] 保留期内本人接回：成功，且不读秒');
    const back = await req('POST', '/api/resume', { client: 'bHOLD_A' });
    check(back.status === 200 && back.data.ok, '老张接回成功', back.data);
    st = (await req('GET', '/api/state')).data;
    check(st.players.some((p) => p && p.human && p.name === '老张'), '这一席回到老张手里');
    check(st.phase !== 'restarting', '接回不读秒：' + st.phase);

    console.log('\n[4] 保留期过期：记录自己消失，这一席回到普通电脑席');
    // 老张刚接回、小李的保留期还没到，等它过期
    let cleared = false;
    for (let i = 0; i < 20; i++) {
      await sleep(300);
      st = (await req('GET', '/api/state')).data;
      if (st.players.filter(Boolean).every((p) => !p.holding)) { cleared = true; break; }
    }
    check(cleared, '过期的代坐牌子没了', st.players.map((p) => p && [p.name, p.holding]));

    console.log('\n[5] 过期后新人能坐进来');
    const ok = await req('POST', '/api/claim', { name: '新来的', human: true, client: 'bHOLD_C' });
    check(ok.status === 200 && ok.data.ok, '新人坐进了空出来的那一席', ok.data);
  } finally {
    srv.kill();
  }

  console.log(failures === 0 ? '\n结果：全部通过' : '\n结果：' + failures + ' 项失败');
  process.exit(failures === 0 ? 0 : 1);
})();