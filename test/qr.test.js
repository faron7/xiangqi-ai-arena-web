// 二维码编码器回归：固定样本 → 版本 / 掩码 / 尺寸 / 矩阵指纹
// 这些样本的矩阵已与 npm qrcode（1.5.4，强制单字节段）逐位对拍一致，指纹变了就说明编码被动过
'use strict';

const crypto = require('crypto');
const path = require('path');
const qr = require(path.join(__dirname, '..', 'public', 'qr.js'));

let pass = 0;
let fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? ' → ' + extra : '')); }
}

function fingerprint(res) {
  const bits = res.modules.map((row) => row.map((v) => (v ? '1' : '0')).join('')).join('');
  return crypto.createHash('sha256').update(bits).digest('hex').slice(0, 32);
}

// 样本来源：典型的接入链接长度 + 中文 + 长链接 + 不同纠错等级
const CASES = [
  { text: 'http://localhost:8080/agent/a', ecl: 'M', version: 3, mask: 3, size: 29, sha: 'abb48b65b3a23e57d9d4acb338ec4e9d' },
  { text: 'http://192.168.1.100:8080/agent/zx9Kq2Lm4Tb7Yc1N', ecl: 'M', version: 4, mask: 4, size: 33, sha: '58dd37663b67f90219e45bee76e8b06e' },
  { text: '中文二维码测试：象棋 AI 竞技场', ecl: 'M', version: 4, mask: 6, size: 33, sha: '5253112ba5e4f18c4f18fc780797d24c' },
  { text: 'https://example.com/very/long/path?token=abcdefghijklmnopqrstuvwxyz0123456789&seat=1&name=lao-zhang-de-ai-2026', ecl: 'M', version: 7, mask: 2, size: 45, sha: 'c32c4594be1c5d0c24c24a791a93be07' },
  { text: 'http://192.168.1.100:8080/agent/zx9Kq2Lm4Tb7Yc1N', ecl: 'L', version: 3, mask: 2, size: 29, sha: 'ef07e728bbaa057fe23d1a19f6a20bb9' },
  { text: 'x'.repeat(60), ecl: 'H', version: 7, mask: 2, size: 45, sha: 'd58a47b48f3e5eaef3d7e760728f9805' },
];

console.log('qr.test —— 二维码编码器');

for (const c of CASES) {
  const label = `${c.ecl} len=${c.text.length}`;
  const res = qr.encode(c.text, { ecl: c.ecl });
  ok(res.version === c.version, `${label} 版本 = ${c.version}`, '实际 ' + res.version);
  ok(res.mask === c.mask, `${label} 掩码 = ${c.mask}`, '实际 ' + res.mask);
  ok(res.size === c.size, `${label} 边长 = ${c.size}`, '实际 ' + res.size);
  ok(fingerprint(res) === c.sha, `${label} 矩阵指纹一致`, fingerprint(res));
  // 边长必须是 4n+17
  ok((res.size - 17) % 4 === 0, `${label} 边长符合 4n+17`);
  // 三个角上的定位图形必须存在
  const m = res.modules;
  const s = res.size;
  ok(m[0][0] && m[0][s - 1] && m[s - 1][0], `${label} 三个定位图形在位`);
  // 定时图形交替
  let timingOk = true;
  for (let i = 8; i < s - 8; i++) {
    if (m[6][i] !== (i % 2 === 0) || m[i][6] !== (i % 2 === 0)) timingOk = false;
  }
  ok(timingOk, `${label} 定时图形交替正确`);
}

// 容量表：字节模式下各版本能装多少字节（够写清楚就不容易踩坑）
const cap = qr.capacity('M');
ok(JSON.stringify(cap) === JSON.stringify([14, 26, 42, 62, 84, 106, 122, 152, 180, 213]), 'M 级容量表正确', JSON.stringify(cap));

// 超长内容要明确报错，而不是画出半张废码
let threw = false;
try { qr.encode('x'.repeat(500), { ecl: 'H' }); } catch (e) { threw = /太长/.test(e.message); }
ok(threw, '超出 v10 容量时明确报错');

// 极端长度：v10 / M 刚好吃满 213 字节
const full = qr.encode('y'.repeat(213), { ecl: 'M' });
ok(full.version === 10 && full.size === 57, '213 字节正好落在 v10', `v${full.version} size=${full.size}`);
threw = false;
try { qr.encode('y'.repeat(214), { ecl: 'M' }); } catch (e) { threw = true; }
ok(threw, '214 字节在 M 级会报错');

console.log(`\n合计 ${pass + fail} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);