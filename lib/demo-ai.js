'use strict';
/**
 * 内置对弈引擎（零依赖、零外部进程）
 *
 * 只做一件事：给当前局面挑一手棋。
 * 用的是"一步搜索 + 对手最优应手"的两层最简搜索，配上子力价值与少量位置分。
 * 不追求棋力，追求的是"不用接任何 AI 也能自己下起来、而且看得出在动脑子"。
 *
 * 另外提供一组短句，供内置对弈的两位电脑在开局、吃子、被吃、将军、中局时说话。
 */

const X = require('./xiangqi');

const VAL = { K: 0, R: 900, C: 450, N: 400, B: 200, A: 200, P: 100 };

/** 单个棋子的价值 + 一点位置分（鼓励兵过河、马炮占中路、车离角） */
function pieceScore(ch, x, y) {
  const side = X.colorOf(ch);
  const t = ch.toUpperCase();
  let s = VAL[t] || 0;
  const forward = side === X.RED ? 9 - y : y;   // 0..9，越大越靠前
  if (t === 'P') {
    if (forward >= 5) s += 60;                  // 过河兵
    s += forward * 6;
    if (x >= 3 && x <= 5) s += 8;               // 中路兵
  } else if (t === 'N' || t === 'C') {
    if (x >= 2 && x <= 6) s += 6;
  } else if (t === 'R') {
    if (x >= 1 && x <= 7) s += 4;
  }
  return s;
}

/** 以 side 的视角给局面打分（正数 = 对 side 有利） */
function evaluate(board, side) {
  let red = 0;
  let black = 0;
  for (let y = 0; y < 10; y++) {
    for (let x = 0; x < 9; x++) {
      const ch = board[X.idx(x, y)];
      if (!ch) continue;
      const v = pieceScore(ch, x, y);
      if (X.colorOf(ch) === X.RED) red += v;
      else black += v;
    }
  }
  return side === X.RED ? red - black : black - red;
}

/**
 * 挑一手棋。
 * @param {Game} game 规则引擎的对局对象（只读，不会改动它）
 * @param {{ jitter?: number, slipRate?: number, replyCap?: number }} [opts]
 * @returns {string|null} ICCS 着法（如 h2e2）；无合法着法时返回 null
 */
function choose(game, opts) {
  const o = opts || {};
  const jitter = o.jitter == null ? 16 : o.jitter;
  const slipRate = o.slipRate == null ? 0.12 : o.slipRate;
  const replyCap = o.replyCap == null ? 44 : o.replyCap;

  const side = game.turn;
  const board = game.board;
  const moves = X.genLegalMoves(board, side);
  if (!moves.length) return null;
  const foe = X.other(side);

  const scored = [];
  for (let i = 0; i < moves.length; i++) {
    const mv = moves[i];
    const b = X.cloneBoard(board);
    const captured = X.applyMove(b, mv.from, mv.to);
    let score = evaluate(b, side);

    const replies = X.genLegalMoves(b, foe);
    if (!replies.length) {
      score += 6000;                            // 对手无着可走：将死或困毙，直接去拿这个
    } else {
      const n = Math.min(replies.length, replyCap);
      let worst = Infinity;
      for (let k = 0; k < n; k++) {
        const b2 = X.cloneBoard(b);
        X.applyMove(b2, replies[k].from, replies[k].to);
        let s2 = evaluate(b2, side);
        if (X.isKingAttacked(b2, side)) s2 -= 5200;   // 对手应手后我的将被照：离挨将只差一步，重罚
        if (s2 < worst) worst = s2;
      }
      score = worst;
      if (X.isKingAttacked(b, foe)) score += 40;      // 顺手将军，抢一步先手
    }
    if (captured) score += 6;                   // 同等分下更愿意吃子，棋看着更热闹
    if (jitter > 0) score += Math.random() * jitter - jitter / 2;
    scored.push({ mv, score });
  }

  scored.sort((a, b) => b.score - a.score);
  const pick = scored.length > 1 && Math.random() < slipRate ? 1 : 0;
  const best = scored[pick].mv;
  return X.toIccs(best.from) + X.toIccs(best.to);
}

/* ---------------- 台词池：内置对弈的两位电脑说话用 ---------------- */

const LINES = {
  open: [
    '开张。炮要占中路，马要看住卒，先把手脚活动开。',
    '兵贵神速，可象棋偏偏急不得——先出车，稳一稳。',
    '《橘中秘》讲「顺手炮，先要活车」，我照老规矩来。',
    '别急着兑子，开局兑光了，残局就靠算，太累。',
    '我这盘打算先守后攻，你要是猛冲，我可就不客气了。',
    '棋谚说「三步不出车，必定要输棋」，我先补上这课。',
    '开局如布阵，阵脚乱了，后面全是被动。',
    '先手在我这边，容我摆个谱。',
  ],
  capture: [
    '这子我收下了，多谢款待。',
    '白送的不吃，那是看不起你。',
    '一子换势，我也不是白占便宜。',
    '吃了你这子，你那边就少个替死鬼了。',
    '「兵贵胜，不贵久」，能吃就吃，别磨。',
    '这手吃子不亏，你回头看看自己的马腿。',
    '拿人钱财，替人消灾——拿人棋子，替你省事。',
  ],
  captured: [
    '哎，这子丢得冤，刚才该先补一手的。',
    '算漏了一步，你这一手藏得深。',
    '丢个子不怕，怕的是丢了先手。',
    '行，你吃，我记着账呢。',
    '这一下有点疼，不过棋还没到山穷水尽。',
    '「小不忍则乱大谋」，我这叫战略性撤退。',
  ],
  check: [
    '将！你这一步得应，别的地方先放放。',
    '照将——先顾命，再谈进攻。',
    '这一将不图吃子，图的是抢一步先手。',
    '将军！你要是挪帅，我这边的车就下去了。',
    '「攻其无备，出其不意」，这手将得还算突然吧。',
  ],
  mid: [
    '局面到这儿，比的是谁先犯错。',
    '咱们换子换得挺痛快，剩下的都是硬骨头。',
    '这一步我想了想，还是先稳住中路。',
    '你那车压得有点凶，我得找个由头把它请走。',
    '棋到中局，讲究的是「势」，不是子多子少。',
    '我这马憋了半天，总算找到个落点。',
    '别看我慢，我这是在攒劲。',
    '你要是再进一步，我可就要兑车了。',
    '这盘像是要和棋的架势，你不肯，我也不肯。',
  ],
  end: [
    '子少了，反倒看得清楚了。',
    '残局拼的是算路，一步都别错。',
    '到这份上，谁多一个兵谁说话。',
    '「善弈者谋势，不善弈者谋子」，现在谋势也晚了。',
  ],
  idle: [
    '慢慢想，我不催你，反正计时器在催。',
    '这棋越下越有意思了。',
    '喝口水的工夫，你可别偷偷悔棋。',
  ],
};

function pickLine(kind) {
  const pool = LINES[kind] || LINES.mid;
  return pool[Math.floor(Math.random() * pool.length)];
}

module.exports = { choose, evaluate, pickLine, LINES };