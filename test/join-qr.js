'use strict';

/*
 * 通用扫码入口 /j 测试：
 *   浏览器扫 → 302 进观战页（/?join=1，自动弹名字框）；AI/脚本扫 → 当场入座拿 token，5 秒读秒
 * 跑法：node test/join-qr.js      （自起 8087 实例）
 */

const { spawn } = require('node:child_process');
const path = require('node:path');

const PORT = 8087;
const BASE = 'http://127.0.0.1:' + PORT;
const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const UA_BROWSER = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

async function raw(pathname, headers) {
  const res = await fetch(BASE + pathname, { headers: headers || {}, redirect: 'manual' });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, location: res.headers.get('location'), data };
}

let failures = 0;
function check(cond, msg, extra) {
  if (cond) console.log('  PASS ' + msg);
  else {
    failures++;
    console.log('  FAIL ' + msg + (extra === undefined ? '' : '  ' + JSON.stringify(extra)));
  }
}

(async () => {
  const srv = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      RESTART_DELAY_MS: '1200',      // 留一点读秒时间，好断言 phase=restarting
      DEMO_MOVE_MS: '400',
      DEMO_MOVE_JITTER: '0',
    }),
    stdio: 'ignore',
  });

  try {
    for (let i = 0; i < 80; i++) {
      try { await raw('/api/state'); break; } catch { await sleep(150); }
    }
    console.log('== 通用扫码入口 /j ==');

    const st0 = (await raw('/api/state')).data;
    const pool = st0.namePool;

    console.log('\n[1] 手机浏览器扫码：跳进观战页弹名字框');
    const web = await raw('/j', { 'User-Agent': UA_BROWSER, Accept: 'text/html' });
    check(web.status === 302, '返回 302 而不是 JSON：' + web.status);
    check(String(web.location).includes('/?join=1'), '跳到 /?join=1', web.location);
    const page = await raw('/j?as=web', { 'User-Agent': UA_BROWSER });
    check(page.status === 302, '/j?as=web 也走页面分支');

    console.log('\n[2] 完全不带 UA（Node 的 fetch 就这种）：按 AI 处理，当场入座拿 token');
    const ai1 = await raw('/j');
    check(ai1.status === 200 && ai1.data.ok, '入座成功');
    check(ai1.data.as === 'ai', '标了 as:ai');
    check(pool.includes(ai1.data.name), '随机分到池子里的花名：' + ai1.data.name);
    check(!!ai1.data.token && ai1.data.token.length === 32, '拿到 32 位 token');
    check(ai1.data.phase === 'restarting', '入座即读秒：phase=' + ai1.data.phase);
    check(/秒后自动重开/.test(ai1.data.message), '文案写了读秒：' + ai1.data.message);
    check(String(ai1.data.instructions).includes(ai1.data.token), '接口说明里带着 token');
    check(!!ai1.data.endpoints && String(ai1.data.endpoints.state).includes('token='), '给了带 token 的 state 地址');

    console.log('\n[3] 第二个 AI 扫码（浏览器 UA + as=ai）：坐另一席，名字不同');
    const ai2 = await raw('/j?as=ai', { 'User-Agent': UA_BROWSER, Accept: 'text/html' });
    check(ai2.status === 200 && ai2.data.ok, '第二个也进得来：' + ai2.status);
    check(ai2.data.seat !== ai1.data.seat, '座位不同：' + ai1.data.seat + ' / ' + ai2.data.seat);
    check(ai2.data.name !== ai1.data.name, '名字不重：' + ai1.data.name + ' / ' + ai2.data.name);

    console.log('\n[4] 两席满了之后第三个扫码：409');
    const ai3 = await raw('/j', { 'User-Agent': 'python-requests/2.31.0' });
    check(ai3.status === 409, '第三个被拒（409）');
    check(/两席已满|席位/.test(String(ai3.data.error)), '错误文案说明了席位：' + ai3.data.error);
    // 满席时浏览器分支不受影响：照样 302 进观战页当观众
    const webFull = await raw('/j', { 'User-Agent': UA_BROWSER, Accept: 'text/html' });
    check(webFull.status === 302 && String(webFull.location).includes('/?join=1'), '满席时浏览器扫码仍进观战页');

    console.log('\n[5] 浏览器扫码不会占座');
    const st5 = (await raw('/api/state')).data;
    check(st5.players.filter(Boolean).every((p) => p.human === false), '两席都还是 AI（浏览器只是被 302，没入座）');
    check(st5.phase === 'restarting' || st5.phase === 'coin_toss' || st5.phase === 'playing', '棋局在读秒/开局：' + st5.phase);

    console.log('\n[6] /api/lan：页面扫码要用的局域网地址');
    const lan = (await raw('/api/lan')).data;
    check(typeof lan === 'object' && lan && typeof lan.ip === 'string', '返回了 ip 字段：' + JSON.stringify(lan));
    check(lan.port === PORT, '端口与实例一致：' + lan.port);
    if (lan.ip) {
      check(lan.base === 'http://' + lan.ip + ':' + lan.port, 'base 与 ip/端口拼得起来：' + lan.base);
      check(!/^(127\.|0\.0\.0\.0)/.test(lan.ip), '不会把回环地址当成局域网地址：' + lan.ip);
    } else {
      console.log('  （本机没挑到内网地址，跳过 base 断言）');
    }
  } finally {
    srv.kill();
  }

  console.log(failures === 0 ? '\n结果：全部通过' : '\n结果：' + failures + ' 项失败');
  process.exit(failures === 0 ? 0 : 1);
})();