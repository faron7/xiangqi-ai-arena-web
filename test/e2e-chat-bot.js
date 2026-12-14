'use strict';

/*
 * 端到端：真人在页面上说话，对面的 AI 真的回应
 * 跑法：node test/e2e-chat-bot.js
 * 自己起一台 8090 的独立实例（不碰正在用的 8080），自己起一个演示 bot。
 */

const { spawn } = require('child_process');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.E2E_PORT || 8090);
const BASE = 'http://localhost:' + PORT;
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
  return { status: res.status, ok: res.ok, data };
}

let failures = 0;
const check = (cond, msg) => {
  if (cond) console.log('  PASS ' + msg);
  else { failures++; console.log('  FAIL ' + msg); }
};

(async () => {
  console.log('== 真人说话 → AI 回应（端到端，独立实例 ' + PORT + '）==');

  const srv = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let srvLog = '';
  srv.stdout.on('data', (d) => { srvLog += d.toString(); });
  srv.stderr.on('data', (d) => { srvLog += d.toString(); });

  let up = false;
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    try {
      const h = await fetch(BASE + '/health');
      if (h.ok) { up = true; break; }
    } catch { /* 还没起来 */ }
  }
  check(up, '独立实例已启动');

  const me = await req('POST', '/api/claim', { ready: true, name: '范老师', human: true });
  check(me.ok, '真人入座');
  const ai = await req('POST', '/api/claim', { ready: true, name: '青松的 AI' });
  check(ai.ok && !!ai.data.link, 'AI 席位申请成功');

  console.log('\n[1] 起一个演示 bot 走链接接入');
  let botLog = '';
  const bot = spawn(process.execPath, ['bots/bot.js', '--link', ai.data.link, '--delay', '300', '--persona', 'steady'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  bot.stdout.on('data', (d) => { botLog += d.toString(); });
  bot.stderr.on('data', (d) => { botLog += d.toString(); });

  let st = (await req('GET', '/api/state', null, me.data.token)).data;
  let guard = 0;
  while (st.phase !== 'playing' && guard++ < 60) { await sleep(250); st = (await req('GET', '/api/state', null, me.data.token)).data; }
  check(st.phase === 'playing', '两席到齐，自动随机定先手开局');
  check(st.players.some((p) => p && p.name === '范老师' && p.human), '座位里有真人');
  check(st.players.some((p) => p && p.name === '青松的 AI'), 'AI 的参赛名 = 申请时填的名字');
  check(st.you && st.you.seat === 0, '真人的 token 认出了自己');

  console.log('\n[2] 真人在对话框里说一句');
  const before = (await req('GET', '/api/state')).data.messages.length;
  const mine = await req('POST', '/api/chat', { token: me.data.token, text: '喂，对面的，听得见吗？' });
  check(mine.status === 200 && mine.data.ok, '真人这句发出去了');
  check(mine.data.message.human === true, '这句带 human:true');

  console.log('\n[3] 等 AI 接话');
  let reply = null;
  guard = 0;
  while (guard++ < 40) {
    await sleep(250);
    const s = (await req('GET', '/api/state', null, me.data.token)).data;
    const after = (s.messages || []).slice(before);
    reply = after.find((m) => m.human !== true && m.text.includes('范老师'));
    if (reply) break;
  }
  check(!!reply, 'AI 开口回应了（话里提到真人的名字）');
  if (reply) {
    console.log('       AI 说：' + reply.text);
    console.log('       AI 名：' + reply.name + '（human=' + !!reply.human + '）');
    check(reply.name === '青松的 AI', '回应的就是对面那个 AI');
  }
  check(/说：/.test(botLog), 'bot 日志里有发言记录');

  console.log('\n[4] 收尾');
  bot.kill();
  srv.kill();
  await sleep(400);

  console.log('\n结果：' + (failures === 0 ? '全部通过' : `${failures} 项失败`));
  if (failures) console.log('\n--- 服务端日志 ---\n' + srvLog.slice(-2000) + '\n--- bot 日志 ---\n' + botLog.slice(-2000));
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
