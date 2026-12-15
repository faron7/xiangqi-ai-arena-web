'use strict';

/*
 * 参赛名测试：名字池 + 随机命名 + 场上不允许同名
 * 跑法：node test/names.js      （自起 8086 实例，RESTART_DELAY_MS=0 让读秒不拖时间）
 */

const { spawn } = require('node:child_process');
const path = require('node:path');

const PORT = 8086;
const BASE = 'http://127.0.0.1:' + PORT;
const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
const getState = async () => (await req('GET', '/api/state')).data;

let failures = 0;
function check(cond, msg, extra) {
  if (cond) console.log('  PASS ' + msg);
  else {
    failures++;
    console.log('  FAIL ' + msg + (extra === undefined ? '' : '  ' + JSON.stringify(extra)));
  }
}

const NEW_NAMES = ['让双马', '先手王', '不悔棋', '中宫炮', '当头将', '棋篓仙', '楚河客', '枰上翁', '九宫闲人', '残局客',
  '悔三手', '臭棋仙', '输不起', '赖棋客', '半吊子', '满盘赢', '盘盘胜', '红先胜', '老棋骨', '坐庄王'];
const OLD_NAMES = ['让三子', '一子定', '棋半仙', '悔棋王', '满盘红', '步步赢', '常胜将', '楚河钓叟', '九宫散人', '枰边老客', '炮镇中宫'];

/** 起一个干净的实例（每段测试各起一个，避免上一段的席位/预订干扰下一段） */
async function boot() {
  const srv = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      RESTART_DELAY_MS: '0',
      DEMO_MOVE_MS: '400',
      DEMO_MOVE_JITTER: '0',
      SWEEP_MS: '1000',
    }),
    stdio: 'ignore',
  });
  for (let i = 0; i < 80; i++) {
    try { return { srv, state: await getState() }; } catch { await sleep(150); }
  }
  throw new Error('实例没起来（端口 ' + PORT + '）');
}
const shutdown = (srv) => new Promise((r) => { srv.once('exit', r); srv.kill(); setTimeout(r, 500); });

(async () => {
  console.log('== 参赛名：名字池 / 随机命名 / 不重名 ==');

  let inst = await boot();
  try {
    console.log('\n[1] 名字池');
    const st = inst.state;
    const pool = st.namePool || [];
    check(pool.length === 31, '池子里 31 个名字：' + pool.length);
    check(new Set(pool).size === pool.length, '池子内没有重复项');
    check(NEW_NAMES.every((n) => pool.includes(n)), '新增的 20 个名字都在池子里', NEW_NAMES.filter((n) => !pool.includes(n)));
    check(OLD_NAMES.every((n) => pool.includes(n)), '原来的 11 个花名也都在池子里', OLD_NAMES.filter((n) => !pool.includes(n)));
    check(typeof st.suggestName === 'string' && st.suggestName.length > 0, '快照里带了一个建议名字：' + st.suggestName);

    console.log('\n[2] 冷启动两台电脑不重名');
    const seats0 = st.players.filter(Boolean);
    check(seats0.length === 2 && seats0[0].name !== seats0[1].name, '两席名字不同：' + seats0.map((p) => p.name).join(' vs '));
    check(seats0.every((p) => pool.includes(p.name)), '电脑的花名都取自池子');

    console.log('\n[3] 不填名字也能申请（服务端随机给一个）');
    const a = await req('POST', '/api/claim', { client: 'bNAMED_A' });
    check(a.status === 200, '申请成功');
    check(pool.includes(a.data.name), '拿到的名字来自池子：' + a.data.name);
    const st3 = await getState();
    const usedBySeats = st3.players.filter(Boolean).map((p) => p.name);
    check(!usedBySeats.includes(a.data.name), '和场上的名字不冲突');

    console.log('\n[4] 撞名被拒，并给出备选');
    const dup = await req('POST', '/api/claim', { name: a.data.name, client: 'bNAMED_B' });
    check(dup.status === 409, '同名第二个申请被拒（409）');
    const sug = (dup.data.suggestions || [])[0];
    check(!!sug && sug !== a.data.name, '返回了不同的备选名字：' + sug);
    check(pool.includes(sug), '备选名字也来自池子');
  } finally {
    await shutdown(inst.srv);
  }

  inst = await boot();
  try {
    console.log('\n[5] 手动填一个场上正在用的名字入座，被拒');
    const st = inst.state;
    const botNames = st.players.filter(Boolean).map((p) => p.name);
    const clash = await req('POST', '/api/claim', { human: true, name: botNames[1], client: 'bNAMED_X' });
    check(clash.status === 409, '用别人（电脑）的名字入座被拒（409）');
    check(String(clash.data.error).includes('已经被占了'), '错误文案说明名字被占：' + clash.data.error);
    check((clash.data.suggestions || []).length === 1, '顺带给了一个能用的备选');

    console.log('\n[6] 本人出战不填名字也能坐');
    const h = await req('POST', '/api/claim', { human: true, client: 'bNAMED_H' });
    check(h.status === 200, '本人入座成功');
    check(st.namePool.includes(h.data.name), '入座拿到池子里的名字：' + h.data.name);
    const st6 = await getState();
    const names = st6.players.filter(Boolean).map((p) => p.name);
    check(names.length === 2 && names[0] !== names[1], '两席名字不同：' + names.join(' vs '));
    check(h.data.name !== botNames[h.data.seat], '新名字和让位那只电脑的花名不同：' + botNames[h.data.seat] + ' → ' + h.data.name);
  } finally {
    await shutdown(inst.srv);
  }

  console.log(failures === 0 ? '\n结果：全部通过' : '\n结果：' + failures + ' 项失败');
  process.exit(failures === 0 ? 0 : 1);
})();