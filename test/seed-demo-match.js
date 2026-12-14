'use strict';

/*
 * 造一个"人机对局 + 双方已经说过话"的场景，供截图或手工试玩。
 * 用法：node test/seed-demo-match.js
 * 会打印真人的 token（浏览器用 ?t=<token> 打开就能接手这个座位）。
 */

const BASE = process.env.BASE || 'http://localhost:8080';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function req(method, p, body, token) {
  const url = BASE + p + (token ? (p.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token) : '');
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

(async () => {
  const human = await req('POST', '/api/claim', { ready: true, name: '范老师', human: true });
  if (!human.data.ok) { console.error('真人入座失败：' + human.data.error); process.exit(1); }

  const ai = await req('POST', '/api/claim', { ready: true, name: '小李的 AI' });
  if (!ai.data.ok) { console.error('AI 席位申请失败：' + ai.data.error); process.exit(1); }

  const entry = await req('GET', '/agent/' + ai.data.link.split('/agent/')[1]);
  if (!entry.data.ok) { console.error('AI 接入失败'); process.exit(1); }

  let st = (await req('GET', '/api/state', null, human.data.token)).data;
  let guard = 0;
  while (st.phase !== 'playing' && guard++ < 40) { await sleep(200); st = (await req('GET', '/api/state', null, human.data.token)).data; }

  await sleep(300);
  await req('POST', '/api/chat', { token: human.data.token, text: '小李，你这炮瞄着我中路，够狠。' });
  await sleep(600);
  await req('POST', '/api/chat', { token: entry.data.token, text: '范老师，虚张声势而已，您尽管应。' });
  await sleep(400);

  const s = (await req('GET', '/api/state')).data;
  console.log('phase=' + s.phase + ' 红方=' + (s.players[0] && s.players[0].name));
  console.log('messages=' + (s.messages || []).length);
  console.log('HUMAN_TOKEN=' + human.data.token);
  console.log('打开：' + BASE + '/?t=' + human.data.token);
})().catch((e) => { console.error(e); process.exit(1); });
