'use strict';

/*
 * 中国象棋规则引擎
 * 棋盘坐标：x = 0..8 从左到右（红方视角），y = 0..9 从红方底线到黑方底线
 * 棋子：红方大写 K A B N R C P，黑方小写 k a b n r c p
 * 对外着法格式：ICCS，如 h2e2（列 a-i + 行 0-9）
 */

const RED = 'red';
const BLACK = 'black';
const FILES = 'abcdefghi';
const CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
const NAME = {
  K: { red: '帅', black: '将' },
  A: { red: '仕', black: '士' },
  B: { red: '相', black: '象' },
  N: { red: '马', black: '马' },
  R: { red: '车', black: '车' },
  C: { red: '炮', black: '炮' },
  P: { red: '兵', black: '卒' },
};
const NAME_TEXT = { red: '红方', black: '黑方' };

function idx(x, y) { return y * 9 + x; }
function inBoard(x, y) { return x >= 0 && x < 9 && y >= 0 && y < 10; }
function colorOf(ch) { return ch ? (ch === ch.toUpperCase() ? RED : BLACK) : null; }
function other(side) { return side === RED ? BLACK : RED; }
function sideName(side) { return NAME_TEXT[side]; }

/* ---------- 棋盘与 FEN ---------- */

function initialBoard() {
  const b = new Array(90).fill(null);
  const put = (x, y, ch) => { b[idx(x, y)] = ch; };
  for (const [x, ch] of [[0, 'R'], [1, 'N'], [2, 'B'], [3, 'A'], [4, 'K'], [5, 'A'], [6, 'B'], [7, 'N'], [8, 'R']]) put(x, 0, ch);
  put(1, 2, 'C'); put(7, 2, 'C');
  for (const x of [0, 2, 4, 6, 8]) put(x, 3, 'P');
  for (const x of [0, 2, 4, 6, 8]) put(x, 6, 'p');
  put(1, 7, 'c'); put(7, 7, 'c');
  for (const [x, ch] of [[0, 'r'], [1, 'n'], [2, 'b'], [3, 'a'], [4, 'k'], [5, 'a'], [6, 'b'], [7, 'n'], [8, 'r']]) put(x, 9, ch);
  return b;
}

function boardToFen(board) {
  const rows = [];
  for (let y = 9; y >= 0; y--) {
    let row = '';
    let empty = 0;
    for (let x = 0; x < 9; x++) {
      const ch = board[idx(x, y)];
      if (ch) {
        if (empty) { row += empty; empty = 0; }
        row += ch;
      } else empty++;
    }
    if (empty) row += empty;
    rows.push(row);
  }
  return rows.join('/');
}

function fenToBoard(fen) {
  const parts = String(fen).trim().split(/\s+/);
  const field = parts[0];
  const rows = field.split('/');
  if (rows.length !== 10) throw new Error('FEN 棋盘部分必须为 10 行');
  const board = new Array(90).fill(null);
  for (let r = 0; r < 10; r++) {
    const y = 9 - r;
    let x = 0;
    for (const ch of rows[r]) {
      if (/[1-9]/.test(ch)) { x += Number(ch); continue; }
      if (!/[kabnrcpKABNRCP]/.test(ch)) throw new Error(`FEN 含非法字符：${ch}`);
      if (x > 8) throw new Error('FEN 某行超出 9 列');
      board[idx(x, y)] = ch;
      x++;
    }
    if (x !== 9) throw new Error(`FEN 第 ${r + 1} 行列数不为 9`);
  }
  const turn = parts[1] === 'b' ? BLACK : RED;
  return { board, turn };
}

function fenFull(game) {
  return `${boardToFen(game.board)} ${game.turn === RED ? 'w' : 'b'} - - 0 ${Math.floor(game.ply / 2) + 1}`;
}

function cloneBoard(board) { return board.slice(); }

/* ---------- 坐标 ---------- */

function toIccs(pos) { return FILES[pos.x] + pos.y; }

/** 单格 ICCS，如 "h2" → {x:7, y:2}；格式不对返回 null */
function parseIccs(str) {
  const s = String(str || '').trim().toLowerCase();
  if (!/^[a-i][0-9]$/.test(s)) return null;
  return { x: FILES.indexOf(s[0]), y: Number(s[1]) };
}

/**
 * 一步的 ICCS，如 "h2e2" → { from:{x,y}, to:{x,y} }；顺带容忍空格和大写，格式不对返回 null
 * （接受 "h2e2" 这种紧凑写法，不接受 "h2-e2"）
 */
function parseMoveStr(str) {
  const s = String(str || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!/^[a-i][0-9][a-i][0-9]$/.test(s)) return null;
  return { from: parseIccs(s.slice(0, 2)), to: parseIccs(s.slice(2, 4)) };
}

/* ---------- 走法生成 ---------- */

function inPalace(x, y, side) {
  if (x < 3 || x > 5) return false;
  return side === RED ? y <= 2 : y >= 7;
}

const ORTHO = [[0, 1], [0, -1], [1, 0], [-1, 0]];
const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const HORSE = [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]];

/** 生成某一格棋子的全部伪合法着法（不检查是否导致自己被将） */
function genMovesFrom(board, x, y) {
  const ch = board[idx(x, y)];
  if (!ch) return [];
  const side = colorOf(ch);
  const type = ch.toUpperCase();
  const out = [];
  const push = (nx, ny) => {
    if (!inBoard(nx, ny)) return false;
    const target = board[idx(nx, ny)];
    if (target && colorOf(target) === side) return false;
    out.push({ from: { x, y }, to: { x: nx, y: ny }, capture: target || null });
    return !target;
  };

  if (type === 'K') {
    for (const [dx, dy] of ORTHO) {
      const nx = x + dx, ny = y + dy;
      if (inBoard(nx, ny) && inPalace(nx, ny, side)) push(nx, ny);
    }
  } else if (type === 'A') {
    for (const [dx, dy] of DIAG) {
      const nx = x + dx, ny = y + dy;
      if (inBoard(nx, ny) && inPalace(nx, ny, side)) push(nx, ny);
    }
  } else if (type === 'B') {
    for (const [dx, dy] of [[2, 2], [2, -2], [-2, 2], [-2, -2]]) {
      const nx = x + dx, ny = y + dy;
      if (!inBoard(nx, ny)) continue;
      if (side === RED && ny > 4) continue;
      if (side === BLACK && ny < 5) continue;
      if (board[idx(x + dx / 2, y + dy / 2)]) continue;
      push(nx, ny);
    }
  } else if (type === 'N') {
    for (const [dx, dy] of HORSE) {
      const nx = x + dx, ny = y + dy;
      if (!inBoard(nx, ny)) continue;
      const legX = x + (Math.abs(dx) === 2 ? Math.sign(dx) : 0);
      const legY = y + (Math.abs(dy) === 2 ? Math.sign(dy) : 0);
      if (board[idx(legX, legY)]) continue;
      push(nx, ny);
    }
  } else if (type === 'R') {
    for (const [dx, dy] of ORTHO) {
      let nx = x + dx, ny = y + dy;
      while (inBoard(nx, ny)) {
        const target = board[idx(nx, ny)];
        if (!target) {
          out.push({ from: { x, y }, to: { x: nx, y: ny }, capture: null });
        } else {
          if (colorOf(target) !== side) out.push({ from: { x, y }, to: { x: nx, y: ny }, capture: target });
          break;
        }
        nx += dx; ny += dy;
      }
    }
  } else if (type === 'C') {
    for (const [dx, dy] of ORTHO) {
      let nx = x + dx, ny = y + dy;
      let screen = false;
      while (inBoard(nx, ny)) {
        const target = board[idx(nx, ny)];
        if (!screen) {
          if (!target) out.push({ from: { x, y }, to: { x: nx, y: ny }, capture: null });
          else screen = true;
        } else if (target) {
          if (colorOf(target) !== side) out.push({ from: { x, y }, to: { x: nx, y: ny }, capture: target });
          break;
        }
        nx += dx; ny += dy;
      }
    }
  } else if (type === 'P') {
    const dir = side === RED ? 1 : -1;
    push(x, y + dir);
    const crossed = side === RED ? y >= 5 : y <= 4;
    if (crossed) { push(x - 1, y); push(x + 1, y); }
  }
  return out;
}

function genPseudoMoves(board, side) {
  const out = [];
  for (let y = 0; y < 10; y++) {
    for (let x = 0; x < 9; x++) {
      const ch = board[idx(x, y)];
      if (!ch || colorOf(ch) !== side) continue;
      out.push(...genMovesFrom(board, x, y));
    }
  }
  return out;
}

function findKing(board, side) {
  const target = side === RED ? 'K' : 'k';
  for (let y = 0; y < 10; y++) {
    for (let x = 0; x < 9; x++) if (board[idx(x, y)] === target) return { x, y };
  }
  return null;
}

/** 将帅照面：同一列且中间无子 */
function kingsFacing(board) {
  const rk = findKing(board, RED);
  const bk = findKing(board, BLACK);
  if (!rk || !bk || rk.x !== bk.x) return false;
  const y1 = Math.min(rk.y, bk.y), y2 = Math.max(rk.y, bk.y);
  for (let y = y1 + 1; y < y2; y++) if (board[idx(rk.x, y)]) return false;
  return true;
}

/** 某一方是否正被将军（含将帅照面） */
function isKingAttacked(board, side) {
  const king = findKing(board, side);
  if (!king) return true;
  if (kingsFacing(board)) return true;
  const opp = other(side);
  for (let y = 0; y < 10; y++) {
    for (let x = 0; x < 9; x++) {
      const ch = board[idx(x, y)];
      if (!ch || colorOf(ch) !== opp) continue;
      for (const mv of genMovesFrom(board, x, y)) {
        if (mv.to.x === king.x && mv.to.y === king.y) return true;
      }
    }
  }
  return false;
}

/**
 * 走一步：**直接改传入的棋盘**（会被洗成走后局面），返回被吃的子（没吃子返回 null）
 * 需要保留原局面就自己先 cloneBoard()
 */
function applyMove(board, from, to) {
  const moving = board[idx(from.x, from.y)];
  const captured = board[idx(to.x, to.y)] || null;
  board[idx(to.x, to.y)] = moving;
  board[idx(from.x, from.y)] = null;
  return captured;
}

function isLegalMove(board, from, to, side) {
  const ch = board[idx(from.x, from.y)];
  if (!ch || colorOf(ch) !== side) return false;
  const target = board[idx(to.x, to.y)];
  if (target && colorOf(target) === side) return false;
  const legal = genLegalMoves(board, side);
  return legal.some((m) => m.from.x === from.x && m.from.y === from.y && m.to.x === to.x && m.to.y === to.y);
}

/** 全部合法着法（已过滤掉导致自己被将/照面/送吃的着法） */
function genLegalMoves(board, side) {
  const out = [];
  for (const mv of genPseudoMoves(board, side)) {
    const test = cloneBoard(board);
    applyMove(test, mv.from, mv.to);
    if (!isKingAttacked(test, side)) out.push(mv);
  }
  return out;
}

/* ---------- 中文记谱 ---------- */

function colLabel(x, side) {
  return side === RED ? CN_NUM[8 - x] : String(x + 1);
}

function rowStepLabel(n, side) {
  return side === RED ? CN_NUM[n - 1] : String(n);
}

/**
 * 生成中文记谱（必须在走子之前调用，用原局面判断前后同列棋子）
 */
function moveNotation(board, from, to) {
  const ch = board[idx(from.x, from.y)];
  if (!ch) return '';
  const side = colorOf(ch);
  const type = ch.toUpperCase();
  const name = NAME[type][side];

  const sameCol = [];
  for (let y = 0; y < 10; y++) {
    const o = board[idx(from.x, y)];
    if (o && o.toUpperCase() === type && colorOf(o) === side) sameCol.push(y);
  }

  let head;
  if (sameCol.length >= 2) {
    sameCol.sort((a, b) => (side === RED ? b - a : a - b));
    const pos = sameCol.indexOf(from.y);
    let posLabel;
    if (sameCol.length === 2) posLabel = pos === 0 ? '前' : '后';
    else if (sameCol.length === 3) posLabel = ['前', '中', '后'][pos];
    else posLabel = pos === 0 ? '前' : pos === sameCol.length - 1 ? '后' : String(pos + 1);
    head = posLabel + name;
  } else {
    head = name + colLabel(from.x, side);
  }

  let act, num;
  if (from.y === to.y) {
    act = '平';
    num = colLabel(to.x, side);
  } else {
    const forward = side === RED ? to.y > from.y : to.y < from.y;
    act = forward ? '进' : '退';
    num = 'RCPK'.includes(type) ? rowStepLabel(Math.abs(to.y - from.y), side) : colLabel(to.x, side);
  }
  return head + act + num;
}

/* ---------- 对局 ---------- */

class Game {
  constructor(options = {}) {
    this.options = Object.assign({ noCaptureLimit: 120, repeatLimit: 3 }, options);
    this.board = initialBoard();
    this.turn = RED;
    this.ply = 0;
    this.history = [];
    this.noCapturePly = 0;
    this.posHashList = [];
    this.posCounts = new Map();
    this.result = null;
    const h = this.hash();
    this.posHashList.push(h);
    this.posCounts.set(h, 1);
  }

  hash() { return `${boardToFen(this.board)} ${this.turn === RED ? 'w' : 'b'}`; }

  /** 用 FEN 装载局面（同时重置重复局面记录），返回自身 */
  load(fen) {
    const { board, turn } = fenToBoard(fen);
    this.board = board;
    this.turn = turn;
    this.ply = 0;
    this.history = [];
    this.noCapturePly = 0;
    this.result = null;
    const h = this.hash();
    this.posHashList = [h];
    this.posCounts = new Map([[h, 1]]);
    return this;
  }

  /**
   * 悔棋：撤回最近 count 手（弃权手也一起撤），把剩下的着法从头重放一遍。
   * 不用"反向走子"，是为了让重复局面计数、无吃子回合数、着法记录都跟真下出来的一样准。
   */
  rewind(count) {
    const total = this.history.length;
    const n = Math.floor(Number(count) || 0);
    if (n <= 0 || total === 0) return { ok: false, error: '没有可以撤回的着法' };
    const keep = Math.max(0, total - n);
    const script = this.history.slice(0, keep).map((m) => (m.skip ? null : m.iccs));

    this.board = initialBoard();
    this.turn = RED;
    this.ply = 0;
    this.history = [];
    this.noCapturePly = 0;
    this.result = null;
    const h0 = this.hash();
    this.posHashList = [h0];
    this.posCounts = new Map([[h0, 1]]);

    for (const iccs of script) {
      const r = iccs ? this.move(iccs) : this.skip();
      if (!r.ok) return { ok: false, error: '重放历史着法失败：' + r.error };
    }
    return { ok: true, removed: total - keep, ply: this.ply, turn: this.turn };
  }

  /** 当前合法着法，ICCS 字符串数组 */
  legalMovesIccs() {
    return genLegalMoves(this.board, this.turn).map((m) => toIccs(m.from) + toIccs(m.to));
  }

  /** 走一步；input 可为 "h2e2" 或 {from,to} */
  move(input) {
    if (this.result) return { ok: false, error: '对局已结束' };
    const mv = typeof input === 'string' ? parseMoveStr(input) : input;
    if (!mv || !mv.from || !mv.to) return { ok: false, error: '着法格式错误，应为 h2e2 形式' };

    const side = this.turn;
    const legal = genLegalMoves(this.board, side);
    const hit = legal.find((m) => m.from.x === mv.from.x && m.from.y === mv.from.y && m.to.x === mv.to.x && m.to.y === mv.to.y);
    if (!hit) return { ok: false, error: '该着法不合法（违反走子规则，或走完后己方被将/将帅照面）' };

    const notation = moveNotation(this.board, hit.from, hit.to);
    const captured = applyMove(this.board, hit.from, hit.to);
    if (captured) this.noCapturePly = 0; else this.noCapturePly++;
    this.ply++;
    this.turn = other(side);

    const after = this.hash();
    this.posHashList.push(after);
    this.posCounts.set(after, (this.posCounts.get(after) || 0) + 1);

    const gaveCheck = isKingAttacked(this.board, this.turn);
    this.history.push({
      ply: this.ply,
      side,
      iccs: toIccs(hit.from) + toIccs(hit.to),
      from: hit.from,
      to: hit.to,
      capture: captured,
      notation,
      gaveCheck,
      fen: fenFull(this),     // 走完这一手之后的局面，回放要用
    });

    this.settle();

    return {
      ok: true,
      iccs: toIccs(hit.from) + toIccs(hit.to),
      notation,
      capture: captured,
      gaveCheck,
      turn: this.turn,
      ply: this.ply,
      result: this.result,
    };
  }

  /** 弃权一手：棋盘不动，只把轮走方交出去（某方超时未走子时用） */
  skip() {
    if (this.result) return { ok: false, error: '对局已结束' };
    const side = this.turn;
    this.noCapturePly++;
    this.ply++;
    this.turn = other(side);

    const after = this.hash();
    this.posHashList.push(after);
    this.posCounts.set(after, (this.posCounts.get(after) || 0) + 1);

    this.history.push({
      ply: this.ply,
      side,
      iccs: null,
      from: null,
      to: null,
      capture: '',
      notation: '超时弃权',
      gaveCheck: false,
      skip: true,
      fen: fenFull(this),
    });

    this.settle();

    return {
      ok: true,
      skipped: true,
      turn: this.turn,
      ply: this.ply,
      result: this.result,
    };
  }

  settle() {
    const side = this.turn;
    const hasMove = genLegalMoves(this.board, side).length > 0;
    if (!hasMove) {
      const checked = isKingAttacked(this.board, side);
      this.result = {
        type: checked ? 'checkmate' : 'stalemate',
        winner: other(side),
        reason: checked ? `${sideName(side)}被将死，${sideName(other(side))}胜` : `${sideName(side)}困毙（无子可动），${sideName(other(side))}胜`,
      };
      return;
    }
    if (this.noCapturePly >= this.options.noCaptureLimit) {
      this.result = {
        type: 'no_capture_draw',
        winner: null,
        reason: `连续 ${Math.round(this.options.noCaptureLimit / 2)} 回合无吃子，判和`,
      };
      return;
    }
    const rep = this.judgeRepetition();
    if (rep) this.result = rep;
  }

  /** 三次重复局面：先判长将，再判和 */
  judgeRepetition() {
    const h = this.hash();
    const seen = [];
    for (let i = 0; i < this.posHashList.length; i++) if (this.posHashList[i] === h) seen.push(i);
    if (seen.length < this.options.repeatLimit) return null;

    const start = seen[0];
    const cur = this.posHashList.length - 1;
    const seg = this.history.slice(start, cur); // 从局面 start 走到局面 cur 的着法
    const allCheck = {};
    for (const s of [RED, BLACK]) {
      const mine = seg.filter((m) => m.side === s);
      allCheck[s] = mine.length > 0 && mine.every((m) => m.gaveCheck);
    }
    if (allCheck[RED] && !allCheck[BLACK]) {
      return { type: 'long_check', winner: BLACK, reason: '红方长将犯规，判红方负' };
    }
    if (allCheck[BLACK] && !allCheck[RED]) {
      return { type: 'long_check', winner: RED, reason: '黑方长将犯规，判黑方负' };
    }
    return { type: 'repetition_draw', winner: null, reason: '同一局面重复三次，双方不变，判和' };
  }

  /** 供前端/接口使用的快照 */
  snapshot() {
    return {
      board: this.board.map((ch) => ch || ''),
      turn: this.turn,
      checked: {
        red: isKingAttacked(this.board, RED),
        black: isKingAttacked(this.board, BLACK),
      },
      ply: this.ply,
      fen: fenFull(this),
      noCapturePly: this.noCapturePly,
      result: this.result,
      legalMoves: this.result ? [] : this.legalMovesIccs(),
      history: this.history.map((m) => ({
        ply: m.ply,
        side: m.side,
        iccs: m.iccs,
        notation: m.notation,
        capture: m.capture || '',
        gaveCheck: !!m.gaveCheck,
        skip: !!m.skip,
        fen: m.fen || '',
      })),
    };
  }
}

module.exports = {
  RED,
  BLACK,
  FILES,
  CN_NUM,
  NAME,
  sideName,
  other,
  colorOf,
  idx,
  inBoard,
  initialBoard,
  boardToFen,
  fenToBoard,
  fenFull,
  cloneBoard,
  toIccs,
  parseIccs,
  parseMoveStr,
  genMovesFrom,
  genPseudoMoves,
  genLegalMoves,
  isLegalMove,
  findKing,
  kingsFacing,
  isKingAttacked,
  applyMove,
  moveNotation,
  colLabel,
  Game,
};
