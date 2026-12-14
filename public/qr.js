/*!
 * qr.js —— 极简二维码编码器（字节模式，版本 1–10，纠错等级 L/M/Q/H）
 * 象棋 AI 竞技场内置，零第三方依赖。
 * 只做一件事：把一段 UTF-8 文本编成模块矩阵，并画到 canvas 上。
 * 参考 ISO/IEC 18004 的公开规则实现；同一目录下的 test/qr.test.js 会用固定样本回归。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.XqQR = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 纠错等级 -> 格式信息里的 2 位取值（L=01, M=00, Q=11, H=10）
  var ECL = { L: 1, M: 0, Q: 3, H: 2 };
  var ECL_ORDER = ['L', 'M', 'Q', 'H'];

  // 每个版本的纠错分块：[每块纠错码字数, [[块数, 每块数据码字数], ...]]
  // 下标 = 版本号 - 1，顺序同 ECL_ORDER
  var RS_BLOCKS = {
    L: [
      [7, [[1, 19]]], [10, [[1, 34]]], [15, [[1, 55]]], [20, [[1, 80]]], [26, [[1, 108]]],
      [18, [[2, 68]]], [20, [[2, 78]]], [24, [[2, 97]]], [30, [[2, 116]]], [18, [[2, 68], [2, 69]]],
    ],
    M: [
      [10, [[1, 16]]], [16, [[1, 28]]], [26, [[1, 44]]], [18, [[2, 32]]], [24, [[2, 43]]],
      [16, [[4, 27]]], [18, [[4, 31]]], [22, [[2, 38], [2, 39]]], [22, [[3, 36], [2, 37]]], [26, [[4, 43], [1, 44]]],
    ],
    Q: [
      [13, [[1, 13]]], [22, [[1, 22]]], [18, [[2, 17]]], [26, [[2, 24]]], [18, [[2, 15], [2, 16]]],
      [24, [[4, 19]]], [18, [[2, 14], [4, 15]]], [22, [[4, 18], [2, 19]]], [20, [[4, 16], [4, 17]]], [24, [[6, 19], [2, 20]]],
    ],
    H: [
      [17, [[1, 9]]], [28, [[1, 16]]], [22, [[2, 13]]], [16, [[4, 9]]], [22, [[2, 11], [2, 12]]],
      [28, [[4, 15]]], [26, [[4, 13], [1, 14]]], [26, [[4, 14], [2, 15]]], [24, [[4, 12], [4, 13]]], [28, [[6, 15], [2, 16]]],
    ],
  };

  // 校正图形中心坐标（版本 1 没有校正图形）
  var ALIGN_POS = [
    [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
    [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
  ];

  var MAX_VERSION = 10;

  /* ---------------- GF(256) 与 Reed-Solomon ---------------- */

  var EXP = new Array(512);
  var LOG = new Array(256);
  (function initGf() {
    var x = 1;
    for (var i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (var j = 255; j < 512; j++) EXP[j] = EXP[j - 255];
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  // 生成多项式：prod_{i=0}^{n-1} (x - a^i)
  function rsGenerator(degree) {
    var poly = [1];
    for (var i = 0; i < degree; i++) {
      var next = new Array(poly.length + 1).fill(0);
      for (var j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];                       // 乘以 x
        next[j + 1] ^= gfMul(poly[j], EXP[i]);    // 乘以 a^i
      }
      poly = next;
    }
    return poly;
  }

  // 用生成多项式做多项式取模，得到纠错码字
  function rsEncode(data, ecLen) {
    var gen = rsGenerator(ecLen);
    var buf = data.concat(new Array(ecLen).fill(0));
    for (var i = 0; i < data.length; i++) {
      var factor = buf[i];
      if (!factor) continue;
      for (var j = 0; j < gen.length; j++) {
        buf[i + j] ^= gfMul(gen[j], factor);
      }
    }
    return buf.slice(data.length);
  }

  /* ---------------- 文本与码字 ---------------- */

  function utf8Bytes(text) {
    var str = String(text == null ? '' : text);
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        var lo = str.charCodeAt(i + 1);
        if (lo >= 0xdc00 && lo <= 0xdfff) {
          c = ((c - 0xd800) << 10) + (lo - 0xdc00) + 0x10000;
          i++;
        }
      }
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
    return out;
  }

  function blockPlan(version, ecl) {
    var idx = ECL_ORDER.indexOf(ecl);
    if (idx < 0) throw new Error('未知纠错等级：' + ecl);
    var spec = RS_BLOCKS[ecl][version - 1];
    if (!spec) throw new Error('不支持的版本：' + version);
    var ecPerBlock = spec[0];
    var groups = spec[1];
    var blocks = [];
    var totalData = 0;
    for (var g = 0; g < groups.length; g++) {
      for (var k = 0; k < groups[g][0]; k++) {
        blocks.push(groups[g][1]);
        totalData += groups[g][1];
      }
    }
    return { ecPerBlock: ecPerBlock, dataLens: blocks, totalData: totalData };
  }

  function countBits(version) { return version < 10 ? 8 : 16; }

  function pickVersion(byteLen, ecl) {
    for (var v = 1; v <= MAX_VERSION; v++) {
      var plan = blockPlan(v, ecl);
      var capacity = plan.totalData * 8;
      if (4 + countBits(v) + byteLen * 8 <= capacity) return v;
    }
    return 0;
  }

  // 生成最终交织后的码字（数据 + 纠错），长度 = 该版本总码字数
  function buildCodewords(bytes, version, ecl) {
    var plan = blockPlan(version, ecl);
    var bits = [];
    function push(val, len) {
      for (var i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    }
    push(0x4, 4);                       // 字节模式
    push(bytes.length, countBits(version));
    for (var i = 0; i < bytes.length; i++) push(bytes[i], 8);

    var capacity = plan.totalData * 8;
    var term = Math.min(4, capacity - bits.length);
    for (var t = 0; t < term; t++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    var dataBytes = [];
    for (var b = 0; b < bits.length; b += 8) {
      var v = 0;
      for (var k = 0; k < 8; k++) v = (v << 1) | bits[b + k];
      dataBytes.push(v);
    }
    var padToggle = true;
    while (dataBytes.length < plan.totalData) {
      dataBytes.push(padToggle ? 0xec : 0x11);
      padToggle = !padToggle;
    }

    var dataBlocks = [];
    var ecBlocks = [];
    var offset = 0;
    for (var bi = 0; bi < plan.dataLens.length; bi++) {
      var chunk = dataBytes.slice(offset, offset + plan.dataLens[bi]);
      offset += plan.dataLens[bi];
      dataBlocks.push(chunk);
      ecBlocks.push(rsEncode(chunk, plan.ecPerBlock));
    }

    var out = [];
    var maxData = Math.max.apply(null, plan.dataLens);
    for (var i2 = 0; i2 < maxData; i2++) {
      for (var g = 0; g < dataBlocks.length; g++) {
        if (i2 < dataBlocks[g].length) out.push(dataBlocks[g][i2]);
      }
    }
    for (var e = 0; e < plan.ecPerBlock; e++) {
      for (var g2 = 0; g2 < ecBlocks.length; g2++) out.push(ecBlocks[g2][e]);
    }
    return out;
  }

  /* ---------------- 矩阵 ---------------- */

  function maskHit(mask, i, j) {
    switch (mask) {
      case 0: return (i + j) % 2 === 0;
      case 1: return i % 2 === 0;
      case 2: return j % 3 === 0;
      case 3: return (i + j) % 3 === 0;
      case 4: return (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0;
      case 5: return ((i * j) % 2) + ((i * j) % 3) === 0;
      case 6: return (((i * j) % 2) + ((i * j) % 3)) % 2 === 0;
      case 7: return (((i + j) % 2) + ((i * j) % 3)) % 2 === 0;
      default: return false;
    }
  }

  function formatBits(ecl, mask) {
    var data = (ECL[ecl] << 3) | mask;
    var rem = data << 10;
    for (var i = 14; i >= 10; i--) {
      if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function versionBits(version) {
    var rem = version << 12;
    for (var i = 17; i >= 12; i--) {
      if ((rem >> i) & 1) rem ^= 0x1f25 << (i - 12);
    }
    return (version << 12) | rem;
  }

  function placeFinder(m, fixed, size, r, c) {
    for (var dy = -1; dy <= 7; dy++) {
      for (var dx = -1; dx <= 7; dx++) {
        var y = r + dy;
        var x = c + dx;
        if (y < 0 || y >= size || x < 0 || x >= size) continue;
        var on = (dy >= 0 && dy <= 6 && (dx === 0 || dx === 6)) ||
                 (dx >= 0 && dx <= 6 && (dy === 0 || dy === 6)) ||
                 (dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4);
        m[y][x] = on;
        fixed[y][x] = true;
      }
    }
  }

  function placeAlign(m, fixed, size, r, c) {
    for (var dy = -2; dy <= 2; dy++) {
      for (var dx = -2; dx <= 2; dx++) {
        var on = (dy === -2 || dy === 2 || dx === -2 || dx === 2 || (dy === 0 && dx === 0));
        m[r + dy][c + dx] = on;
        fixed[r + dy][c + dx] = true;
      }
    }
  }

  function newGrid(size, fill) {
    var g = new Array(size);
    for (var y = 0; y < size; y++) g[y] = new Array(size).fill(fill);
    return g;
  }

  function buildMatrix(version, codewords, ecl, mask) {
    var size = version * 4 + 17;
    var m = newGrid(size, false);
    var fixed = newGrid(size, false);

    // 定位图形（含分隔符）与定时图形
    placeFinder(m, fixed, size, 0, 0);
    placeFinder(m, fixed, size, 0, size - 7);
    placeFinder(m, fixed, size, size - 7, 0);
    for (var i = 8; i < size - 8; i++) {
      var on = i % 2 === 0;
      if (!fixed[6][i]) { m[6][i] = on; fixed[6][i] = true; }
      if (!fixed[i][6]) { m[i][6] = on; fixed[i][6] = true; }
    }

    // 校正图形
    var pos = ALIGN_POS[version - 1];
    for (var a = 0; a < pos.length; a++) {
      for (var b = 0; b < pos.length; b++) {
        var r = pos[a];
        var c = pos[b];
        if ((r <= 8 && c <= 8) || (r <= 8 && c >= size - 9) || (r >= size - 9 && c <= 8)) continue;
        placeAlign(m, fixed, size, r, c);
      }
    }

    // 预留格式信息区（先占位，选好掩码后再写）
    for (var k = 0; k < 9; k++) {
      if (!fixed[8][k]) { fixed[8][k] = true; m[8][k] = false; }
      if (!fixed[k][8]) { fixed[k][8] = true; m[k][8] = false; }
    }
    for (var k2 = 0; k2 < 8; k2++) {
      fixed[8][size - 1 - k2] = true;
      fixed[size - 1 - k2][8] = true;
    }
    m[size - 8][8] = true;
    fixed[size - 8][8] = true;

    // 版本信息（版本 7 起）
    if (version >= 7) {
      for (var vi = 0; vi < 18; vi++) {
        fixed[Math.floor(vi / 3)][size - 11 + (vi % 3)] = true;
        fixed[size - 11 + (vi % 3)][Math.floor(vi / 3)] = true;
      }
    }

    // 数据区：从右下开始两列一组往上/下蛇形填
    var bitIndex = 0;
    var totalBits = codewords.length * 8;
    var inc = -1;
    var row = size - 1;
    for (var col = size - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (;;) {
        for (var cc = 0; cc < 2; cc++) {
          var x = col - cc;
          if (!fixed[row][x]) {
            var dark = false;
            if (bitIndex < totalBits) {
              dark = ((codewords[bitIndex >> 3] >> (7 - (bitIndex & 7))) & 1) === 1;
            }
            m[row][x] = maskHit(mask, row, x) ? !dark : dark;
            bitIndex++;
          }
        }
        row += inc;
        if (row < 0 || row >= size) {
          row -= inc;
          inc = -inc;
          break;
        }
      }
    }

    // 格式信息
    var fb = formatBits(ecl, mask);
    for (var f = 0; f < 15; f++) {
      var bit = ((fb >> f) & 1) === 1;
      if (f < 6) m[f][8] = bit;
      else if (f < 8) m[f + 1][8] = bit;
      else m[size - 15 + f][8] = bit;

      if (f < 8) m[8][size - 1 - f] = bit;
      else if (f === 8) m[8][7] = bit;
      else m[8][15 - f - 1] = bit;
    }
    m[size - 8][8] = true;

    // 版本信息
    if (version >= 7) {
      var vb = versionBits(version);
      for (var q = 0; q < 18; q++) {
        var vbit = ((vb >> q) & 1) === 1;
        m[Math.floor(q / 3)][size - 11 + (q % 3)] = vbit;
        m[size - 11 + (q % 3)][Math.floor(q / 3)] = vbit;
      }
    }

    return m;
  }

  // 四条惩罚规则（分值对着常见实现来，保证「挑哪个掩码」跟主流库一致）
  function penalty(m, size) {
    var score = 0;
    var x, y, i;

    // 规则 1：同色连续 5 个以上，罚 3 + (长度 - 5)
    for (y = 0; y < size; y++) {
      var runRow = 1;
      for (x = 1; x < size; x++) {
        if (m[y][x] === m[y][x - 1]) runRow++;
        else { if (runRow >= 5) score += 3 + (runRow - 5); runRow = 1; }
      }
      if (runRow >= 5) score += 3 + (runRow - 5);
    }
    for (x = 0; x < size; x++) {
      var runCol = 1;
      for (y = 1; y < size; y++) {
        if (m[y][x] === m[y - 1][x]) runCol++;
        else { if (runCol >= 5) score += 3 + (runCol - 5); runCol = 1; }
      }
      if (runCol >= 5) score += 3 + (runCol - 5);
    }

    // 规则 2：2x2 同色块，每块罚 3
    for (y = 0; y < size - 1; y++) {
      for (x = 0; x < size - 1; x++) {
        var v = m[y][x];
        if (v === m[y][x + 1] && v === m[y + 1][x] && v === m[y + 1][x + 1]) score += 3;
      }
    }

    // 规则 3：1:1:3:1:1 且一侧有 4 个浅色的图形，出现一次罚 40
    // 用 11 位滑动窗口比对 10111010000(0x5D0) / 00001011101(0x05D)
    for (y = 0; y < size; y++) {
      var bitsRow = 0;
      var bitsCol = 0;
      for (x = 0; x < size; x++) {
        bitsRow = ((bitsRow << 1) & 0x7ff) | (m[y][x] ? 1 : 0);
        if (x >= 10 && (bitsRow === 0x5d0 || bitsRow === 0x05d)) score += 40;
        bitsCol = ((bitsCol << 1) & 0x7ff) | (m[x][y] ? 1 : 0);
        if (x >= 10 && (bitsCol === 0x5d0 || bitsCol === 0x05d)) score += 40;
      }
    }

    // 规则 4：黑块比例每偏离 50% 一个 5% 档位，罚 10
    var dark = 0;
    for (y = 0; y < size; y++) {
      for (x = 0; x < size; x++) if (m[y][x]) dark++;
    }
    var total = size * size;
    score += Math.abs(Math.ceil((dark * 100 / total) / 5) - 10) * 10;
    return score;
  }

  /* ---------------- 对外接口 ---------------- */

  // encode(text, {ecl:'M', mask:null}) -> {size, modules(boolean[][]; true=黑), version, mask}
  function encode(text, opts) {
    opts = opts || {};
    var ecl = String(opts.ecl || 'M').toUpperCase();
    if (ECL_ORDER.indexOf(ecl) < 0) ecl = 'M';
    var bytes = utf8Bytes(text);
    var version = opts.version || pickVersion(bytes.length, ecl);
    if (!version) throw new Error('内容太长，超出二维码容量');
    var codewords = buildCodewords(bytes, version, ecl);

    var mask = opts.mask;
    if (mask == null) {
      var best = null;
      for (var i = 0; i < 8; i++) {
        var cand = buildMatrix(version, codewords, ecl, i);
        var score = penalty(cand, version * 4 + 17);
        if (!best || score < best.score) best = { score: score, mask: i, m: cand };
      }
      mask = best.mask;
      return { size: best.m.length, modules: best.m, version: version, mask: mask, ecl: ecl };
    }
    var m = buildMatrix(version, codewords, ecl, mask);
    return { size: m.length, modules: m, version: version, mask: mask, ecl: ecl };
  }

  // 画到 canvas：opts {ecl, quiet, dark, light, size(CSS 像素, 0=按像素密度自适应)}
  function draw(canvas, text, opts) {
    opts = opts || {};
    var res = encode(text, opts);
    var quiet = opts.quiet == null ? 4 : opts.quiet;
    var total = res.size + quiet * 2;
    var dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    var cssSize = opts.size || 0;
    var scale = 1;
    if (cssSize) scale = Math.max(1, Math.floor((cssSize * dpr) / total));
    else scale = Math.max(1, Math.round(dpr));
    var px = total * scale;
    canvas.width = px;
    canvas.height = px;
    canvas.style.width = Math.round(px / dpr) + 'px';
    canvas.style.height = Math.round(px / dpr) + 'px';
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = opts.light || '#ffffff';
    ctx.fillRect(0, 0, px, px);
    ctx.fillStyle = opts.dark || '#101417';
    for (var y = 0; y < res.size; y++) {
      for (var x = 0; x < res.size; x++) {
        if (!res.modules[y][x]) continue;
        ctx.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
      }
    }
    return res;
  }

  return {
    encode: encode,
    draw: draw,
    capacity: function (ecl) {
      var out = [];
      for (var v = 1; v <= MAX_VERSION; v++) {
        var plan = blockPlan(v, ECL_ORDER.indexOf(ecl) < 0 ? 'M' : ecl);
        out.push(Math.floor((plan.totalData * 8 - 4 - countBits(v)) / 8));
      }
      return out;
    },
  };
});