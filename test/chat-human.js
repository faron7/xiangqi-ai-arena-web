'use strict';

/*
 * 真人对话测试：坐下的真人和 AI 共用一条对话通道
 * 跑法：node test/chat-human.js （需要 8080 服务）
 */

const BASE = process.env.BASE || 'http://localhost:8080';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function req(method, path, body) {
  const res = await fetch(BASE + path, {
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
  console.log('== 真人对话（人 <=> AI 同一通道）==');
  check((await req('GET', '/api/state')).data.autoSeats.length === 2, '开局两席都是内置电脑');
  await req('POST', '/api/reset', { confirm: true });
  await sleep(200);

  console.log('\n[1] 真人入座');
  const me = await req('POST', '/api/claim', { name: '范老师', human: true, client: 'bCHAT_ME' });
  check(me.ok && typeof me.data.token === 'string', '本人出战拿到 token');

  console.log('\n[2] 真人发一句话');
  const m1 = await req('POST', '/api/chat', { token: me.data.token, text: '我先手，请多指教' });
  check(m1.status === 200 && m1.data.ok, '真人发言成功');
  check(m1.data.message.human === true, '消息标记 human:true（AI 能认出这是真人）');
  check(m1.data.message.name === '范老师', '署名是真人自己的名字');
  check(typeof m1.data.message.id === 'number', '消息带自增 id');

  console.log('\n[3] 观战者（不带 token）也能看到这句');
  const watch = (await req('GET', '/api/state')).data;
  check(Array.isArray(watch.messages) && watch.messages.length === 1, '围观者拿到 messages');
  check(watch.messages[0].text === '我先手，请多指教', '内容原文可见');
  check(watch.messages[0].human === true, '围观者也能看出是真人说的');
  check(!watch.you, '围观者没有 you 字段（不能发言、不能走子）');

  console.log('\n[4] 第二席派 AI 并接入');
  const ai = await req('POST', '/api/claim', { name: '小李的 AI', client: 'bCHAT_AI' });
  check(!!ai.data.link, 'AI 席位申请成功');
  const entry = await req('GET', '/agent/' + ai.data.link.split('/agent/')[1]);
  const aiToken = entry.data.token;
  check(!!aiToken, 'AI 通过链接拿到 token');

  console.log('\n[5] AI 回一句，真人这边能看到');
  await sleep(500);
  const m2 = await req('POST', '/api/chat', { token: aiToken, text: '请你先行，我让你三步' });
  check(m2.status === 200 && m2.data.ok, 'AI 发言成功');
  check(m2.data.message.human === false, 'AI 消息 human:false');
  const stMine = (await req('GET', '/api/state?token=' + me.data.token)).data;
  check(stMine.messages.length === 2, '真人这边看到两条消息（自己 + AI）');
  check(stMine.messages[1].name === '小李的 AI', '第二条是 AI 说的');
  check(stMine.messages[1].id > stMine.messages[0].id, '消息 id 递增（前端按 id 排序）');

  console.log('\n[6] 没坐下的人发不了言');
  const outsider = await req('POST', '/api/chat', { token: 'not-a-real-token', text: '我也想说' });
  check(outsider.status === 403, '无效 token 被拒绝（403）');

  console.log('\n[7] 内容校验');
  const empty = await req('POST', '/api/chat', { token: me.data.token, text: '   ' });
  check(empty.status === 400, '空白消息被拒绝（400）');
  const long = await req('POST', '/api/chat', { token: me.data.token, text: '啊'.repeat(201) });
  check(long.status === 400, '超过 200 字被拒绝（400）');

  console.log('\n[8] 发太快会被限流');
  await sleep(500);
  await req('POST', '/api/chat', { token: me.data.token, text: '第一句' });
  const fast = await req('POST', '/api/chat', { token: me.data.token, text: '紧接着第二句' });
  check(fast.status === 429, '400ms 内连发被限流（429）');

  console.log('\n[9] 收尾：双方同意重开，直接开新局（席位保留）');
  await req('POST', '/api/reset', { confirm: true });
  await sleep(150);
  await req('POST', '/api/rematch', { token: me.data.token, agree: true });
  await sleep(150);
  const reset = await req('POST', '/api/rematch', { token: aiToken, agree: true });
  check(reset.ok && reset.data.reset === true, '两票到位，重开生效');
  const clean = (await req('GET', '/api/state')).data;
  check(clean.players.filter((p) => p && !p.auto).length === 2, '两席人马保留，没有清场');
  check(clean.game.history.length === 0, '新局棋谱清空');

  console.log('\n结果：' + (failures === 0 ? '全部通过' : `${failures} 项失败`));
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
