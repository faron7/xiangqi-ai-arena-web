'use strict';

/*
 * 超时弃权 + 重开表决测试
 * 需要一个短时限的服务实例：PORT=8081 TIME_LIMIT_MS=6000 node server.js
 * 跑法：BASE=http://localhost:8081 node test/rematch-skip.js
 */

const BASE = process.env.BASE || 'http://localhost:8081';
const LIMIT_MS = Number(process.env.LIMIT_MS || 6000);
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
  console.log('== 超时弃权 + 重开表决 ==');
  check((await req('GET', '/api/state')).data.autoSeats.length === 2, '刚启动时两席都是内置电脑');
  await req('POST', '/api/reset', { confirm: true });
  await sleep(200);

  console.log('\n[1] 两人接链入场开局');
  const a = await req('POST', '/api/claim', { name: '甲' });
  const b = await req('POST', '/api/claim', { name: '乙' });
  check(a.ok && b.ok, '两个席位都申请成功');
  const ea = await req('GET', '/agent/' + a.data.link.split('/agent/')[1]);
  const eb = await req('GET', '/agent/' + b.data.link.split('/agent/')[1]);
  check(!!ea.data.token && !!eb.data.token, '两个 AI 都通过链接拿到 token');

  let st = (await req('GET', '/api/state')).data;
  let guard = 0;
  while (st.phase !== 'playing' && guard++ < 40) { await sleep(200); st = (await req('GET', '/api/state')).data; }
  check(st.phase === 'playing', '对局开始');

  console.log(`\n[2] 谁都不走子，等 ${LIMIT_MS / 1000} 秒看会不会判负`);
  const before = { turn: st.turn, moveNumber: st.moveNumber };
  await sleep(LIMIT_MS + 1200);
  const after = (await req('GET', '/api/state')).data;
  check(after.phase === 'playing', '超时后对局仍在继续（没有判负）');
  check(after.moveNumber === before.moveNumber + 1, `moveNumber 递增（${before.moveNumber} → ${after.moveNumber}）`);
  check(after.turn !== before.turn, `轮次交给对手（${before.turn} → ${after.turn}）`);
  const lastHist = after.game.history[after.game.history.length - 1];
  check(lastHist && lastHist.skip === true, '棋谱里记了一手「超时弃权」');
  check(lastHist && lastHist.notation === '超时弃权', '记谱文字是「超时弃权」');
  check(after.game.ply === after.moveNumber - 1, `半回合数同步推进（ply=${after.game.ply}）`);

  console.log('\n[3] 观战者请求重开，一方否决即作废');
  const rq = await req('POST', '/api/reset', { confirm: true });
  check(rq.ok && rq.data.pending === true, '请求发出但没重置');
  check((await req('GET', '/api/state')).data.rematch !== null, 'state 里有待表决的重开请求');
  const no = await req('POST', '/api/rematch', { token: ea.data.token, agree: false });
  check(no.ok && no.data.rejected === true, '一票否决，请求作废');
  const s2 = (await req('GET', '/api/state')).data;
  check(s2.rematch === null && s2.phase === 'playing', '否决后请求消失，对局继续');

  console.log('\n[4] 再请求一次，两票同意才重置');
  const rq2 = await req('POST', '/api/reset', { confirm: true });
  check(rq2.data.pending === true, '再次发出请求');
  const y1 = await req('POST', '/api/rematch', { token: ea.data.token, agree: true });
  check(y1.data.reset === false && y1.data.agree === 1, '第一票同意，尚未重置');
  const y2 = await req('POST', '/api/rematch', { token: eb.data.token, agree: true });
  check(y2.data.reset === true, '第二票同意，立即重置');
  const s3 = (await req('GET', '/api/state')).data;
  check(s3.players.filter((p) => p && !p.auto).length === 2, '重开后两席人马保留', (s3.players || []).map((p) => p && p.name));
  check(s3.game && s3.game.history.length === 0, '新局棋谱清空');

  console.log('\n[5] 新局里再请求重开，仍然要两票');
  const direct = await req('POST', '/api/reset', { confirm: true });
  check(direct.data.pending === true && !direct.data.reset, '新局里发起重开先挂起表决', direct.data);

  console.log(failures === 0 ? '\n结果：全部通过' : `\n结果：${failures} 项失败`);
  process.exit(failures ? 1 : 0);
})();
