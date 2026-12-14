'use strict';
const BASE = process.env.BASE || 'http://localhost:8080';
const post = async (path, body) => {
  const r = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return r.json();
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await post('/api/reset', { confirm: true });
  await sleep(250);
  const a = await post('/api/claim', { ready: true, name: '老张' });
  const b = await post('/api/claim', { ready: true, name: '小李' });
  if (!a.ok || !b.ok) {
    console.error('claim failed', a, b);
    process.exit(1);
  }
  console.log(a.link);
  console.log(b.link);
})();
