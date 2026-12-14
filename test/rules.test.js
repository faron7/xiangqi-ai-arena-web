'use strict';

const assert = require('node:assert');
const X = require('../lib/xiangqi');

let pass = 0, fail = 0;
const cases = [];
function test(name, fn) { cases.push([name, fn]); }

const mv = (b, s) => X.parseMoveStr(s);

test('开局红黑双方合法着法均为 44 个', () => {
  const b = X.initialBoard();
  assert.strictEqual(X.genLegalMoves(b, X.RED).length, 44);
  assert.strictEqual(X.genLegalMoves(b, X.BLACK).length, 44);
});

test('FEN 往返一致', () => {
  const b = X.initialBoard();
  const fen = X.boardToFen(b);
  assert.strictEqual(fen, 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR');
  const back = X.fenToBoard(fen);
  assert.deepStrictEqual(back.board, b);
  assert.strictEqual(back.turn, X.RED);
});

test('ICCS 坐标与中文记谱', () => {
  const b = X.initialBoard();
  const m1 = mv(b, 'h2e2');
  assert.strictEqual(X.moveNotation(b, m1.from, m1.to), '炮二平五');
  const m2 = mv(b, 'b0c2');
  assert.strictEqual(X.moveNotation(b, m2.from, m2.to), '马八进七');
  const m3 = mv(b, 'b7e7');
  assert.strictEqual(X.moveNotation(b, m3.from, m3.to), '炮2平5');
});

test('将帅照面时不能走成同列', () => {
  const { board } = X.fenToBoard('4k4/9/9/9/9/9/9/9/9/4K4 w');
  const legal = X.genLegalMoves(board, X.RED);
  assert.strictEqual(legal.length, 2);
  assert.deepStrictEqual(legal.map((m) => X.toIccs(m.to)).sort(), ['d0', 'f0']);
});

test('将死判定', () => {
  const { board } = X.fenToBoard('3k5/9/9/9/9/9/9/9/9/3RRK3 b');
  assert.strictEqual(X.genLegalMoves(board, X.BLACK).length, 0);
  assert.strictEqual(X.isKingAttacked(board, X.BLACK), true);
});

test('困毙判定（无子可动但未被将）', () => {
  const { board } = X.fenToBoard('3k5/R8/9/9/9/9/9/9/9/4RK3 b');
  assert.strictEqual(X.isKingAttacked(board, X.BLACK), false);
  assert.strictEqual(X.genLegalMoves(board, X.BLACK).length, 0);
});

test('马蹩腿', () => {
  // 红马 b0，走 b0c2 的马腿在 b1；b1 放红兵 -> 不合法
  const { board } = X.fenToBoard('4k4/9/9/9/9/9/9/9/1P7/1N1K5 w');
  const hit = X.genLegalMoves(board, X.RED).some((m) => X.toIccs(m.from) === 'b0' && X.toIccs(m.to) === 'c2');
  assert.strictEqual(hit, false);
});

test('炮吃子必须有炮架', () => {
  const canHit = (fen) => {
    const { board } = X.fenToBoard(fen);
    return X.genLegalMoves(board, X.RED).some((m) => X.toIccs(m.from) === 'd2' && X.toIccs(m.to) === 'd9');
  };
  assert.strictEqual(canHit('3r1k3/9/9/9/9/9/9/3C5/9/3K5 w'), false, '中间无子时炮不能吃');
  assert.strictEqual(canHit('3r1k3/9/9/9/3p5/9/9/3C5/9/3K5 w'), true, '中间恰有一个炮架时炮应能吃');
});

test('炮不能隔两个子吃子、也不能吃炮架本身', () => {
  const { board } = X.fenToBoard('3r1k3/9/9/3p5/9/3p5/9/3C5/9/3K5 w'); // d6、d4 两个子
  const legal = X.genLegalMoves(board, X.RED).filter((m) => X.toIccs(m.from) === 'd2');
  const targets = legal.map((m) => X.toIccs(m.to));
  assert.strictEqual(targets.includes('d9'), false, '隔两个子不能吃');
  assert.strictEqual(targets.includes('d4'), false, '炮架本身不能吃');
  assert.strictEqual(targets.includes('d6'), true, '隔一个炮架打第二个子应合法');
});

test('将军判定', () => {
  const { board } = X.fenToBoard('4k4/9/9/9/9/9/9/9/9/4R3K w');
  assert.strictEqual(X.isKingAttacked(board, X.BLACK), true);
});

test('长将判负：红车反复将军第三次循环时判红负', () => {
  const g = new X.Game().load('4R4/3k5/9/9/9/9/9/9/9/5K3 w');
  const script = ['e9d9', 'd8e8', 'd9e9', 'e8d8', 'e9d9', 'd8e8', 'd9e9', 'e8d8'];
  for (const s of script) {
    const r = g.move(s);
    assert.strictEqual(r.ok, true, `着法 ${s} 应合法：${r.error || ''}`);
  }
  assert.ok(g.result, '应对局结束');
  assert.strictEqual(g.result.type, 'long_check');
  assert.strictEqual(g.result.winner, X.BLACK);
});

test('三次重复判和（双方均非长将）', () => {
  const g = new X.Game().load('4k4/9/9/9/9/9/9/9/9/R4K3 w');
  const script = ['a0a1', 'e9d9', 'a1a0', 'd9e9', 'a0a1', 'e9d9', 'a1a0', 'd9e9'];
  for (const s of script) {
    const r = g.move(s);
    assert.strictEqual(r.ok, true, `着法 ${s} 应合法：${r.error || ''}`);
  }
  assert.ok(g.result, '应对局结束');
  assert.strictEqual(g.result.type, 'repetition_draw');
  assert.strictEqual(g.result.winner, null);
});

test('60 回合无吃子判和（用小阈值验证计数器）', () => {
  const g = new X.Game({ noCaptureLimit: 4 });
  const script = ['h2e2', 'b7e7', 'b0c2', 'h9g7'];
  for (const s of script) {
    const r = g.move(s);
    assert.strictEqual(r.ok, true, `着法 ${s} 应合法：${r.error || ''}`);
  }
  assert.ok(g.result);
  assert.strictEqual(g.result.type, 'no_capture_draw');
});

test('超时弃权：只把轮次交出去，棋盘不动、对局继续', () => {
  const g = new X.Game();
  const before = X.boardToFen(g.board);
  const r = g.skip();
  assert.strictEqual(r.ok, true);
  assert.strictEqual(g.turn, X.BLACK, '弃权后轮到黑方');
  assert.strictEqual(g.ply, 1);
  assert.strictEqual(X.boardToFen(g.board), before, '棋盘一个子都没动');
  assert.strictEqual(g.result, null, '弃权本身不结束对局');
  assert.strictEqual(g.history[0].notation, '超时弃权');
  assert.strictEqual(g.history[0].skip, true);
  assert.strictEqual(g.move('h9g7').ok, true, '对手照常能走子');
});

test('双方反复弃权会自然判和（局面重复三次）', () => {
  const g = new X.Game();
  for (let i = 0; i < 3; i++) {
    g.skip();
    g.skip();
  }
  assert.ok(g.result, '双方一直不走，重复局面应判和');
  assert.strictEqual(g.result.type, 'repetition_draw');
});

test('非法着法被拒绝、合法着法被接受', () => {
  const g = new X.Game();
  assert.strictEqual(g.move('a0a5').ok, false, '红车 a0 被己方兵 a3 挡住');
  assert.strictEqual(g.move('e0e2').ok, false, '红帅不能一次走两格');
  assert.strictEqual(g.move('e0e1').ok, true, '红帅进一格应合法');
});

(async () => {
  for (const [name, fn] of cases) {
    try {
      await fn();
      pass++;
      console.log(`  PASS  ${name}`);
    } catch (e) {
      fail++;
      console.log(`  FAIL  ${name}`);
      console.log(`        ${e.message}`);
    }
  }
  console.log(`\n结果：${pass} 通过，${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();
