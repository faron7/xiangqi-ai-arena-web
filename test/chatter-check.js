/**
 * 话痨验证：起两个演示 bot 对弈一段时间，统计双方说了多少句、有多少是重复的。
 * 用法： node test/chatter-check.js [秒数，默认40]
 * 注意：会清空当前房间（需要服务已启动）。
 */
const path = require('path');
const { spawn } = require('child_process');

const BASE = process.env.BASE || 'http://localhost:8080';
const SECONDS = Number(process.argv[2] || 40);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(p, o) {
  const res = await fetch(BASE + p, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o || {}),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function main() {
  console.log(`清场并开两位话痨 AI，观察 ${SECONDS} 秒…`);
  await post('/api/reset', { confirm: true, token: '' }).catch(() => {});
  await sleep(200);

  const bots = [
    ['话痨小满', 'chatty'],
    ['赤焰', 'aggressive'],
  ];
  const procs = bots.map(([name, persona]) => spawn(process.execPath, [
    path.join(__dirname, '..', 'bots', 'bot.js'),
    '--name', name, '--persona', persona, '--url', BASE, '--delay', '600',
  ], { cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'] }));

  const logs = [];
  procs.forEach((p, i) => {
    p.stdout.on('data', (d) => logs.push(String(d).trim()));
    p.stderr.on('data', (d) => logs.push(`[${bots[i][0]} ERR] ${String(d).trim()}`));
  });

  await sleep(SECONDS * 1000);

  const s = await (await fetch(BASE + '/api/state')).json();
  const msgs = s.messages || [];
  const texts = msgs.map((m) => m.text);
  const uniq = new Set(texts);
  const byName = {};
  msgs.forEach((m) => { byName[m.name] = (byName[m.name] || 0) + 1; });

  console.log(`\n阶段 = ${s.phase}，手数 = ${(s.game && s.game.history || []).length}`);
  console.log(`消息总数 = ${msgs.length}，其中不重复 = ${uniq.size}（去重率 ${(uniq.size / (msgs.length || 1) * 100).toFixed(0)}%）`);
  console.log('各人说：' + Object.entries(byName).map(([k, v]) => `${k} ${v} 句`).join('，'));
  console.log('\n最近 12 句：');
  texts.slice(-12).forEach((t) => console.log('  · ' + t));

  procs.forEach((p) => { try { p.kill(); } catch {} });
  await sleep(300);
  console.log('\nbot 日志尾部：');
  logs.slice(-8).forEach((l) => console.log('  ' + l));
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
