(function () {
  'use strict';

  // 棋盘尺寸：桌面一格 56px；窄屏按可用宽度等比缩，保证九路全在屏内（手机也能下）
  var BASE_CELL = 56;
  var CELL = 56;
  var PAD = 50;
  var BW = PAD * 2 + 8 * CELL;
  var BH = PAD * 2 + 9 * CELL;
  var FILES = 'abcdefghi';

  var GLYPH = {
    K: '帅', A: '仕', B: '相', N: '马', R: '车', C: '炮', P: '兵',
    k: '将', a: '士', b: '象', n: '马', r: '车', c: '炮', p: '卒',
  };

  // 服务端未开局时用于显示的初始摆法（y=0 在底部）
  var INIT = [
    'RNBAKABNR', '.........', '.C.....C.', 'P.P.P.P.P', '.........',
    '.........', 'p.p.p.p.p', '.c.....c.', '.........', 'rnbakabnr',
  ];

  var canvas = document.getElementById('board');
  var ctx = canvas.getContext('2d');
  var phaseBadge = document.getElementById('phaseBadge');
  var turnInfo = document.getElementById('turnInfo');
  var clockFill = document.getElementById('clockFill');
  var clockText = document.getElementById('clockText');
  var chatBox = document.getElementById('chat');
  var chatText = document.getElementById('chatText');
  var chatSend = document.getElementById('chatSend');
  var movesBox = document.getElementById('moves');
  var coinBox = document.getElementById('coinBox');
  var drawAnim = null;   // 「定先手」文字轮换的 requestAnimationFrame 句柄
  var resultBanner = document.getElementById('resultBanner');
  var resetBtn = document.getElementById('resetBtn');
  var msgCount = document.getElementById('msgCount');
  var moveCount = document.getElementById('moveCount');

  var state = null;
  var prevPhase = null;
  var clockOffset = 0;
  var renderedMsgKey = '';
  var renderedMoveKey = '';
  var es = null;

  /* ---------------- 基础绘制 ---------------- */

  // 黑方视角：整个棋盘转 180°，自己的子永远在下方（象棋软件通行做法）。
  // 只翻转"格子到像素"的映射，棋子字形仍然正着画，所以文字不会倒过来。
  var flip = false;
  // ?flip=1 可强制黑方视角（截图验收观战席用；本来只有执黑的那一席会自动翻）
  var FORCE_FLIP = /[?&]flip=(1|b|black)\b/i.test(location.search);

  function px(x) { return PAD + (flip ? 8 - x : x) * CELL; }
  function py(y) { return PAD + (flip ? y : 9 - y) * CELL; }

  function line(x1, y1, x2, y2) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  // 按容器宽度（和屏幕高度）算一格多大：手机上小一点，桌面保持原尺寸
  function layoutBoard() {
    var vw = window.innerWidth || document.documentElement.clientWidth || 360;
    var vh = (window.visualViewport && window.visualViewport.height) || window.innerHeight || 800;
    var holderW = (canvas.parentNode && canvas.parentNode.clientWidth) || 0;
    // 视口宽度是硬上限：canvas 自身的宽度会把父容器撑开，不夹一下会互相推着越长越大
    var maxW = vw - (vw <= 880 ? 28 : 48);
    var avail = holderW ? Math.min(holderW, maxW) : maxW;
    var cell = Math.floor(avail / 9.8);

    // 横屏手机高度紧张时，别让棋盘把整屏顶满
    var byHeight = Math.floor((vh * 0.72) / 10.8);
    if (byHeight > 0 && byHeight < cell) cell = byHeight;

    CELL = Math.max(24, Math.min(BASE_CELL, cell));
    PAD = Math.round(CELL * 0.9);
    BW = PAD * 2 + 8 * CELL;
    BH = PAD * 2 + 9 * CELL;
  }

  // 细节尺寸随格子缩放：小棋盘上的字、框、小标记不能还按 56px 的绝对尺寸画
  function sk(v) { return v * (CELL / BASE_CELL); }

  function initCanvas() {
    var dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(BW * dpr);
    canvas.height = Math.round(BH * dpr);
    canvas.style.width = BW + 'px';
    canvas.style.height = BH + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'butt';
  }

  // 尺寸变了就重排重画（局面、选中、动画状态都是模块变量，不会丢）
  function relayoutBoard() {
    layoutBoard();
    initCanvas();
    draw();
  }

  function drawBoardBase() {
    var g = ctx.createLinearGradient(0, 0, BW, BH);
    g.addColorStop(0, '#f2ddb6');
    g.addColorStop(0.5, '#e7c996');
    g.addColorStop(1, '#d9b478');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, BW, BH);

    // 外框
    ctx.strokeStyle = '#8a5a2b';
    ctx.lineWidth = 3;
    ctx.strokeRect(PAD - sk(22), PAD - sk(22), 8 * CELL + sk(44), 9 * CELL + sk(44));
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(90,58,26,.6)';
    ctx.strokeRect(PAD - sk(15), PAD - sk(15), 8 * CELL + sk(30), 9 * CELL + sk(30));

    // 横线
    ctx.strokeStyle = 'rgba(94,62,28,.82)';
    ctx.lineWidth = 1;
    for (var y = 0; y < 10; y++) line(px(0), py(y), px(8), py(y));

    // 竖线：边线连通，中间七条在河界断开
    for (var x = 0; x < 9; x++) {
      if (x === 0 || x === 8) {
        line(px(x), py(0), px(x), py(9));
      } else {
        line(px(x), py(0), px(x), py(4));
        line(px(x), py(5), px(x), py(9));
      }
    }

    // 九宫斜线
    ctx.strokeStyle = 'rgba(94,62,28,.7)';
    palace(3, 0, 5, 2);
    palace(3, 7, 5, 9);

    // 河界
    var midY = (py(4) + py(5)) / 2;
    ctx.fillStyle = 'rgba(86,54,22,.6)';
    ctx.font = '600 ' + Math.max(11, Math.round(sk(21))) + 'px "KaiTi","STKaiti","SimSun",serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('楚  河', px(2), midY);
    ctx.fillText('汉  界', px(6), midY);

    // 兵位与炮位小标记
    ctx.strokeStyle = 'rgba(94,62,28,.55)';
    ctx.lineWidth = 1.4;
    [[0, 3], [2, 3], [4, 3], [6, 3], [8, 3], [0, 6], [2, 6], [4, 6], [6, 6], [8, 6],
     [1, 2], [7, 2], [1, 7], [7, 7]].forEach(function (p) {
      markCross(px(p[0]), py(p[1]));
    });
  }

  function palace(x1, y1, x2, y2) {
    ctx.beginPath();
    ctx.moveTo(px(x1), py(y1));
    ctx.lineTo(px(x2), py(y2));
    ctx.moveTo(px(x2), py(y1));
    ctx.lineTo(px(x1), py(y2));
    ctx.stroke();
  }

  function markCross(cx, cy) {
    var d = sk(4), len = sk(5);
    [[1, 1], [1, -1], [-1, 1], [-1, -1]].forEach(function (s) {
      ctx.beginPath();
      ctx.moveTo(cx + s[0] * d, cy + s[1] * (d + len));
      ctx.lineTo(cx + s[0] * d, cy + s[1] * d);
      ctx.lineTo(cx + s[0] * (d + len), cy + s[1] * d);
      ctx.stroke();
    });
  }

  function boardArray(s) {
    if (s && s.game && Array.isArray(s.game.board) && s.game.board.length === 90) return s.game.board;
    var arr = new Array(90).fill('');
    for (var y = 0; y < 10; y++) {
      for (var x = 0; x < 9; x++) {
        var c = INIT[y][x];
        if (c !== '.') arr[y * 9 + x] = c;
      }
    }
    return arr;
  }

  // o（可选）：{ lift 抬起的像素、scale 缩放、alpha 透明度、dx/dy 额外偏移、shadow 阴影强度 }
  function drawPiece(x, y, ch, o) {
    o = o || {};
    var lift = o.lift || 0;
    var sc = (o.scale == null) ? 1 : o.scale;
    var alpha = (o.alpha == null) ? 1 : o.alpha;
    var cx = px(x) + (o.dx || 0);
    var cy = py(y) - lift + (o.dy || 0);
    var r = CELL * 0.42 * sc;
    var isRed = ch === ch.toUpperCase();

    ctx.save();
    if (alpha < 1) ctx.globalAlpha = alpha;
    // 抬得越高，影子越大越淡——这是"离桌"的视觉线索
    ctx.shadowColor = 'rgba(60,30,5,' + (0.35 - Math.min(0.2, lift * 0.012)).toFixed(3) + ')';
    ctx.shadowBlur = sk(9) + Math.min(16, lift * 1.4);
    ctx.shadowOffsetY = sk(3) + lift * 0.55;
    var grad = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.4, r * 0.15, cx, cy, r);
    grad.addColorStop(0, '#fffdf6');
    grad.addColorStop(0.62, '#f2dfbe');
    grad.addColorStop(1, '#d9c096');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.save();
    if (alpha < 1) ctx.globalAlpha = alpha;
    ctx.lineWidth = 2;
    ctx.strokeStyle = isRed ? 'rgba(163,38,45,.85)' : 'rgba(42,52,64,.85)';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();

    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(139,90,43,.4)';
    ctx.beginPath();
    ctx.arc(cx, cy, r - sk(4.5) * sc, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = isRed ? '#a92b32' : '#26313d';
    ctx.font = '700 ' + Math.round(CELL * 0.58 * sc) + 'px "KaiTi","STKaiti","SimSun",serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(GLYPH[ch] || ch, cx, cy + 1);
    ctx.restore();
  }

  /* ---------------- 棋子动效：抬子 → 走子 → 落子 ---------------- */

  // 300ms 是正常手感；?slowanim=8000 可以把动画拉慢，方便截图/录屏验收
  var ANIM_MS = (function () {
    var m = /[?&]slowanim=(\d+)/.exec(location.search);
    return m ? Math.max(600, Math.min(20000, Number(m[1]))) : 300;
  })();
  var SEL_RISE_MS = 150;    // 选中棋子时"抬起来"的用时
  var pieceAnim = null;     // { from, to, ch, cap, start, dur }
  var animRaf = null;
  var renderedBoard = null; // 上一帧真正画出来的棋盘（判断被吃的是哪颗子）
  var lastHistLen = null;   // 上一帧看到的 history 长度
  var selAt = 0;            // 选中动作的时间戳（做抬起小动画）

  function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
  function easeInOutSine(t) { return 0.5 - Math.cos(Math.PI * t) / 2; }

  function cellIndex(iccs) { return Number(iccs[1]) * 9 + (iccs.charCodeAt(0) - 97); }

  // 新的一手进来时挂上动画：抬子（起手）→ 走子（弧线滑过去）→ 落子（回弹 + 金圈）
  function startPieceAnim(prevArr) {
    var h = historyNow();
    var last = h.length ? h[h.length - 1] : null;
    if (!last || !last.iccs || !prevArr) return;
    var from = last.iccs.slice(0, 2);
    var to = last.iccs.slice(2, 4);
    var fi = cellIndex(from);
    var ti = cellIndex(to);
    var ch = prevArr[fi];
    if (!ch) return;                      // 起点没子（异常局面）就别演了
    pieceAnim = {
      from: { x: fi % 9, y: Math.floor(fi / 9) },
      to: { x: ti % 9, y: Math.floor(ti / 9) },
      ch: ch,
      cap: prevArr[ti] || '',
      start: performance.now(),
      dur: ANIM_MS,
    };
    kickAnim();
  }

  function animBusy() {
    var now = performance.now();
    if (pieceAnim && now - pieceAnim.start < pieceAnim.dur) return true;
    if (sel && selAt && now - selAt < SEL_RISE_MS) return true;
    return false;
  }

  // 动画期间每帧重画；画完最后一帧后自己收手
  function kickAnim() {
    if (animRaf) return;
    animRaf = requestAnimationFrame(function step() {
      animRaf = null;
      var more = animBusy();
      draw();
      if (more) animRaf = requestAnimationFrame(step);
      else if (pieceAnim) pieceAnim = null;
    });
  }

  function drawPieceAnim(a) {
    var t = Math.min(1, (performance.now() - a.start) / a.dur);

    // 被吃的子：走子过半时开始缩着淡出，像被"揭"走
    if (a.cap) {
      var kc = Math.max(0, Math.min(1, (t - 0.45) / 0.35));
      if (kc < 1) {
        drawPiece(a.to.x, a.to.y, a.cap, { alpha: 1 - kc * 0.95, scale: 1 - 0.4 * kc, lift: 3 * kc });
      }
    }

    var fx = a.from.x, fy = a.from.y, tx = a.to.x, ty = a.to.y;
    var f, lift, scale;
    if (t < 0.16) {
      // ① 抬子：原地抬离桌面、略微放大
      var k1 = easeOutCubic(t / 0.16);
      f = 0; lift = sk(8) * k1; scale = 1 + 0.06 * k1;
    } else if (t < 0.76) {
      // ② 走子：沿直线滑过去，中段抬得最高，落点前收势
      var k2 = easeInOutSine((t - 0.16) / 0.6);
      f = k2; lift = sk(8) + sk(10) * Math.sin(Math.PI * k2); scale = 1.06;
    } else {
      // ③ 落子：砸下来回弹一下（略压扁再恢复）
      var k3 = (t - 0.76) / 0.24;
      f = 1;
      lift = sk(8) * (1 - easeOutCubic(k3));
      scale = 1.06 - 0.06 * k3 - 0.1 * Math.sin(Math.PI * k3);
    }

    var cx = px(fx) + (px(tx) - px(fx)) * f;
    var cy = py(fy) + (py(ty) - py(fy)) * f - lift;
    // 走子途中拖一点淡淡的残影，速度感更明显
    if (t > 0.16 && t < 0.76) {
      ctx.save();
      ctx.globalAlpha = 0.16;
      ctx.fillStyle = '#f2dfbe';
      ctx.beginPath();
      ctx.arc(cx, cy + 6, CELL * 0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    drawPiece(fx + (tx - fx) * f, fy + (ty - fy) * f, a.ch, { lift: lift, scale: scale });

    // 落定金圈：告诉观众"就是这一步"
    if (t > 0.72) {
      var kr = Math.min(1, (t - 0.72) / 0.28);
      ctx.save();
      ctx.globalAlpha = 0.7 * (1 - kr);
      ctx.strokeStyle = 'rgba(201,162,39,.95)';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(px(tx), py(ty), CELL * 0.42 + CELL * 0.3 * kr, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  /* ---------------- 回放：点棋谱看历史局面 ---------------- */

  var replayPly = null;   // null = 跟着实时走；数字 = 停在第 N 手之后的局面
  // 支持带 ?ply=N 打开页面，直接停在那一手（分享复盘位置 / 截图验收都用得上）
  var pendingPly = Number((location.search.match(/[?&]ply=(\d+)/) || [])[1] || 0);

  function blankBoard() {
    var arr = new Array(90).fill('');
    for (var y = 0; y < 10; y++) {
      for (var x = 0; x < 9; x++) {
        var c = INIT[y][x];
        if (c !== '.') arr[y * 9 + x] = c;
      }
    }
    return arr;
  }

  // FEN 第一行是黑方底线（y=9），最后一行才是红方底线（y=0）
  function parseFen(fen) {
    var arr = new Array(90).fill('');
    var rows = String(fen || '').split(' ')[0].split('/');
    for (var r = 0; r < rows.length && r < 10; r++) {
      var y = 9 - r;
      var x = 0;
      for (var i = 0; i < rows[r].length; i++) {
        var ch = rows[r][i];
        if (ch >= '1' && ch <= '9') { x += Number(ch); continue; }
        if (x < 9 && y >= 0) arr[y * 9 + x] = ch;
        x++;
      }
    }
    return arr;
  }

  function historyNow() {
    return (state && state.game && state.game.history) || [];
  }

  // 当前该画哪套棋子：回放看历史，否则看实时
  function displayBoard() {
    var h = historyNow();
    if (replayPly === null || !state || !state.game) return boardArray(state);
    var k = Math.max(0, Math.min(replayPly, h.length));
    if (k === 0 || !h.length) return blankBoard();
    var m = h[k - 1];
    return (m && m.fen) ? parseFen(m.fen) : blankBoard();
  }

  function replayMove() {
    var h = historyNow();
    if (replayPly === null) return h.length ? h[h.length - 1] : null;
    var k = Math.max(1, Math.min(replayPly, h.length));
    return h[k - 1] || null;
  }

  function drawLastMove(s) {
    var last = replayMove();
    // 超时弃权那一手没有 iccs（棋盘没动），没有"最后一步"可标
    if (!last || !last.iccs) return;
    var from = last.iccs.slice(0, 2);
    var to = last.iccs.slice(2, 4);
    ctx.save();
    ctx.strokeStyle = 'rgba(201,162,39,.9)';
    ctx.lineWidth = 2.2;
    [[from[0], from[1]], [to[0], to[1]]].forEach(function (p) {
      var cx = px(FILES.indexOf(p[0]));
      var cy = py(Number(p[1]));
      ctx.beginPath();
      ctx.arc(cx, cy, CELL * 0.47, 0, Math.PI * 2);
      ctx.stroke();
    });
    ctx.restore();
  }

  function drawChecked(s) {
    if (replayPly !== null) return;   // 回放时不标将军（那是当时的局面，不是现在）
    if (!s || !s.game || !s.game.checked) return;
    var arr = boardArray(s);
    var targets = [];
    if (s.game.checked.red) targets.push('K');
    if (s.game.checked.black) targets.push('k');
    if (!targets.length) return;
    for (var i = 0; i < 90; i++) {
      if (targets.indexOf(arr[i]) < 0) continue;
      var cx = px(i % 9), cy = py(Math.floor(i / 9));
      ctx.save();
      ctx.strokeStyle = 'rgba(210,40,40,.85)';
      ctx.lineWidth = 3;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.arc(cx, cy, CELL * 0.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  function draw() {
    var now = performance.now();
    ctx.clearRect(0, 0, BW, BH);
    drawBoardBase();
    drawLastMove(state);
    var arr = displayBoard();
    renderedBoard = arr ? arr.slice() : null;
    var anim = (pieceAnim && replayPly === null && now - pieceAnim.start < pieceAnim.dur) ? pieceAnim : null;
    var animTo = anim ? (anim.to.y * 9 + anim.to.x) : -1;
    for (var y = 0; y < 10; y++) {
      for (var x = 0; x < 9; x++) {
        var idx = y * 9 + x;
        var ch = arr[idx];
        if (!ch) continue;
        if (idx === animTo) continue;               // 落点上的子交给动画去画
        if (sel && sel.x === x && sel.y === y) {
          // 选中的子轻轻抬起、略微放大，像被手指捏起来
          var k = selAt ? Math.min(1, (now - selAt) / SEL_RISE_MS) : 1;
          var e = easeOutCubic(k);
          drawPiece(x, y, ch, { lift: sk(5) * e, scale: 1 + 0.035 * e });
          continue;
        }
        drawPiece(x, y, ch);
      }
    }
    if (anim) drawPieceAnim(anim);
    drawChecked(state);
    drawSelection();
  }

  /* ---------------- 本人参与对战：点棋盘走子 ---------------- */

  var sel = null;          // {x, y} 当前选中的己方棋子
  var moving = false;      // 正在提交，防连点

  function iccsAt(x, y) { return String.fromCharCode(97 + x) + y; }

  function ownPieceAt(arr, x, y, color) {
    var ch = arr[y * 9 + x];
    if (!ch) return false;
    var isRedPiece = ch >= 'A' && ch <= 'Z';
    return color === 'red' ? isRedPiece : !isRedPiece;
  }

  function legalTargets() {
    if (!sel || !state || !state.game) return [];
    var from = iccsAt(sel.x, sel.y);
    var out = [];
    (state.game.legalMoves || []).forEach(function (m) {
      if (m.slice(0, 2) === from) out.push(m.slice(2, 4));
    });
    return out;
  }

  function drawSelection() {
    if (!sel) return;
    var cx = px(sel.x);
    var cy = py(sel.y);
    ctx.save();

    var targets = legalTargets();
    ctx.fillStyle = 'rgba(24, 118, 210, .55)';
    ctx.strokeStyle = 'rgba(24, 118, 210, .85)';
    for (var i = 0; i < targets.length; i++) {
      var tx = targets[i].charCodeAt(0) - 97;
      var ty = Number(targets[i][1]);
      ctx.beginPath();
      ctx.arc(px(tx), py(ty), CELL * 0.13, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.strokeStyle = 'rgba(24, 118, 210, .95)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cx, cy, CELL * 0.46, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  canvas.addEventListener('click', function (e) {
    if (moving || !state || state.phase !== 'playing') return;
    if (replayPly !== null) { flash('正在回放，点棋盘上的「回到最新」再走子'); return; }
    if (!state.you || !state.you.isYourTurn || !state.you.color) return;
    var arr = boardArray(state);
    if (!arr) return;

    var rect = canvas.getBoundingClientRect();
    var mx = (e.clientX - rect.left) * (BW / (rect.width || BW));
    var my = (e.clientY - rect.top) * (BH / (rect.height || BH));
    var rawX = Math.round((mx - PAD) / CELL);      // 屏上第几列（从左往右）
    var rawY = Math.round((my - PAD) / CELL);      // 屏上第几行（从上往下）
    var gx = flip ? 8 - rawX : rawX;               // 翻转时列号镜像
    var gy = flip ? rawY : 9 - rawY;               // 翻转时行号直接落回逻辑坐标
    if (gx < 0 || gx > 8 || gy < 0 || gy > 9) return;

    if (sel && sel.x === gx && sel.y === gy) { sel = null; draw(); return; }

    if (ownPieceAt(arr, gx, gy, state.you.color)) {
      sel = { x: gx, y: gy };
      selAt = performance.now();     // 抬子小动画
      kickAnim();
      draw();
      return;
    }
    if (!sel) return;

    var from = iccsAt(sel.x, sel.y);
    var move = from + iccsAt(gx, gy);
    var ok = (state.game.legalMoves || []).indexOf(move) >= 0;
    if (!ok) return;

    var moveNumber = state.moveNumber;
    sel = null;
    draw();

    moving = true;
    fetch('/api/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: myToken, move: move, moveNumber: moveNumber }),
    }).then(function (r) {
      return r.json().then(function (body) { return { status: r.status, body: body }; });
    }).then(function (res) {
      moving = false;
      if (res.status !== 200 || !res.body.ok) flash(res.body.error || '这一手没走成');
    }).catch(function () {
      moving = false;
      flash('连不上服务，确认服务还在运行');
    });
  });

  /* ---------------- 文案 ---------------- */

  function esc(str) {
    return String(str == null ? '' : str).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function colorName(c) { return c === 'red' ? '红方' : c === 'black' ? '黑方' : '—'; }

  // 剩余时间写成 mm:ss（这里只用来显示"还有多久释放"，不参与计时判定）
  function fmtClock(ms) {
    var left = Math.max(0, Math.ceil((ms - (Date.now() + clockOffset)) / 1000));
    var m = Math.floor(left / 60);
    var s2 = left % 60;
    return m + ':' + (s2 < 10 ? '0' : '') + s2;
  }

  // 每秒刷一遍所有预订席的读秒（元素不多，直接按属性找）
  function tickPendingLeft() {
    var els = document.querySelectorAll('[data-pending-until]');
    for (var i = 0; i < els.length; i++) {
      var until = Number(els[i].getAttribute('data-pending-until'));
      if (!until) continue;
      var left = until - (Date.now() + clockOffset);
      var text = left > 0 ? ('还有 ' + fmtClock(until) + ' 释放') : '正在释放…';
      if (els[i].textContent !== text) els[i].textContent = text;
      els[i].classList.toggle('urgent', left > 0 && left <= 60000);   // 最后 1 分钟标红
    }
  }

  /* ---------------- 界面更新 ---------------- */

  function renderPlayers(s) {
    for (var i = 0; i < 2; i++) {
      var card = document.getElementById('player' + i);
      var p = (s.players || [])[i];
      var active = !!(p && s.phase === 'playing' && p.color === s.turn);
      var reserved = !!(p && p.status === 'reserved');
      card.classList.toggle('active', active);
      card.classList.toggle('empty', !p);
      card.classList.toggle('reserved', reserved);
      if (!p) {
        card.innerHTML = '<div class="avatar">?</div>' +
          '<div class="pinfo"><strong>补位中</strong>' +
          '<span class="muted">内置电脑马上接管这一席</span></div>' +
          '<div class="side-tag">—</div>';
        continue;
      }
      var c = p.color || '';
      var mineSeat = !!(s.you && s.you.seat === i);
      var myClaim = typeof s.claimedSeat === 'number' && s.claimedSeat === i;
      var iAmHere = mineSeat || (myClaim && p.human);   // 本人坐在这儿（哪怕没带 ?t=token）
      var isAuto = !!p.auto;
      var holding = isAuto && !!p.holding;
      var colorTag = p.color ? colorName(p.color) : (p.human ? '真人' : 'AI');
      // 顺序有讲究：预订席虽然此刻是电脑在打（auto=true），但要先说「待接入」，
      // 不然观众会以为这一席还空着、能坐
      var sub;
      var tagText;
      if (reserved) {
        // 预订席有读秒：到点没接入就把座位放回内置电脑，所以这里把剩余时间写出来（tickClock 每秒刷）
        sub = '座位 ' + i + ' · 预订已发出，等 AI 接入（电脑先顶着）';
        tagText = '待接入';
      } else if (isAuto) {
        if (holding) {
          // 代坐席：把"离开了多久 / 还有多久判负"写清楚，观众才知道这一局为什么突然判负
          var awayMin = p.leftAt ? Math.floor((Date.now() + clockOffset - p.leftAt) / 60000) : 0;
          var leftMin = p.leaveLoseAt ? Math.max(0, Math.ceil((p.leaveLoseAt - (Date.now() + clockOffset)) / 60000)) : 0;
          var awayText = awayMin >= 1 ? ('离开 ' + awayMin + ' 分钟') : '刚离开';
          sub = '座位 ' + i + ' · 电脑替 ' + (p.holdingName || '他') + ' 下着 · ' + awayText +
            '，再不回来 ' + leftMin + ' 分钟判负';
          tagText = '代坐';
        } else {
          sub = '座位 ' + i + ' · 内置电脑';
          tagText = '电脑';
        }
      } else if (iAmHere) {
        sub = '座位 ' + i + ' · 就是你';
        tagText = '你 · ' + colorTag;
      } else if (myClaim) {
        sub = '座位 ' + i + ' · 你派出的 AI';
        tagText = colorTag;
      } else {
        sub = '座位 ' + i + ' · ' + (p.human ? '真人' : 'AI');
        tagText = colorTag;
      }
      card.classList.toggle('auto-seat', isAuto && !reserved);
      card.innerHTML =
        '<div class="avatar ' + c + '">' + esc(p.name.slice(0, 1)) + '</div>' +
        '<div class="pinfo"><strong>' + esc(p.name) + '</strong>' +
        '<span class="muted">' + sub + '</span>' +
        (reserved && p.expiresAt
          ? '<span class="pending-left" data-pending-until="' + p.expiresAt + '">还有 ' +
            fmtClock(p.expiresAt) + ' 释放</span>'
          : '') +
        '</div>' +
        '<div class="side-tag ' + c + '">' + tagText + '</div>';
    }
  }

  function renderPhase(s) {
    var text = '等待中';
    var cls = '';
    if (s.phase === 'restarting') {
      text = restartLeftSecs() + ' 秒后开局';
      cls = 'coin';
    } else if (s.phase === 'waiting') {
      var n = (s.players || []).filter(Boolean).length;
      text = '等待入场 ' + n + '/2';
    } else if (s.phase === 'coin_toss') {
      text = '定先手';
      cls = 'coin';
    } else if (s.phase === 'playing') {
      text = '对局中';
      cls = 'playing';
    } else if (s.phase === 'finished') {
      text = '已结束';
      cls = 'finished';
    }
    phaseBadge.textContent = text;
    phaseBadge.className = 'phase-badge ' + cls;
  }

  /* 有人坐下：中间弹一条「XXX 已坐下」+ 大大的秒数倒计时（5、4、3、2、1） */
  var restartDeadline = 0;   // 读秒结束的时刻，换到本地时间轴，秒数在本地自己跳

  function syncRestartDeadline(s) {
    restartDeadline = (s && s.restart)
      ? (Number(s.restart.at) || (Date.now() + clockOffset + (s.restart.leftMs || 0)))
      : 0;
  }

  function restartLeftSecs() {
    if (!restartDeadline) return 0;
    return Math.max(0, Math.ceil((restartDeadline - (Date.now() + clockOffset)) / 1000));
  }

  function updateRestartNum() {
    var num = document.getElementById('restartNum');
    if (!num) return;
    var txt = String(restartLeftSecs());
    // 顶栏那行「N 秒后自动重开」、徽标「N 秒后开局」也一起跟着跳，别让它们停在第一帧
    var inline = turnInfo.querySelector('[data-restart-left]');
    if (inline && inline.textContent !== txt) inline.textContent = txt;
    if (phaseBadge && state && state.phase === 'restarting') {
      var badge = txt + ' 秒后开局';
      if (phaseBadge.textContent !== badge) phaseBadge.textContent = badge;
    }
    if (num.textContent === txt) return;      // 数字没变就别动，免得每 90ms 重播动画
    num.textContent = txt;
    // 重播一次缩放动画：摘类 → 强制重排 → 挂回去
    num.classList.remove('ticks');
    void num.offsetWidth;
    num.classList.add('ticks');
  }

  function renderRestart(s) {
    var mask = document.getElementById('restartMask');
    var title = document.getElementById('restartTitle');
    var sub = document.getElementById('restartSub');
    if (!mask) return;
    if (!s || !s.restart) { mask.hidden = true; restartDeadline = 0; return; }
    syncRestartDeadline(s);
    mask.hidden = false;
    var who = s.restart.name || '';
    title.textContent = who ? ('「' + who + '」已坐下') : '棋局即将重开';
    if (sub) sub.textContent = '后自动重开，' + (s.restart.human ? '电脑让位，' : '') + '换上新阵容接着下';
    updateRestartNum();
  }

  function renderTurn(s) {
    var iAmSeated = !!(s.you && s.you.seat != null);
    if (s.phase === 'restarting') {
      var left = restartLeftSecs();
      turnInfo.innerHTML = '<span class="dot"></span>' +
        (s.restart && s.restart.name
          ? '「' + esc(s.restart.name) + '」已坐下 · <strong><span data-restart-left>' + left + '</span> 秒后自动重开</strong>'
          : '棋局即将重开 · <strong><span data-restart-left>' + left + '</span> 秒</strong>');
      return;
    }
    if (s.phase === 'waiting') {
      turnInfo.innerHTML = '<span class="dot"></span>' + (iAmSeated
        ? '你已坐进座位 ' + s.you.seat + '，等另一位参与人（人或 AI）进场就开局'
        : '等待两位参与人入场…');
      return;
    }
    if (s.phase === 'coin_toss') {
      turnInfo.innerHTML = '<span class="dot"></span>正在随机决定谁执红先行，稍等';
      return;
    }
    if (s.phase === 'finished') {
      var total = (s.game && s.game.history) ? s.game.history.length : 0;
      turnInfo.innerHTML = '<span class="dot"></span>对局结束 · 共 ' + total + ' 手';
      return;
    }
    var mover = null;
    (s.players || []).forEach(function (p) { if (p && p.color === s.turn) mover = p; });
    var round = Math.floor((s.moveNumber - 1) / 2) + 1;
    var mine = iAmSeated && s.you.color === s.turn;
    turnInfo.innerHTML = '<span class="dot ' + s.turn + '"></span>' +
      esc(colorName(s.turn)) + '先行 · 第 ' + round + ' 回合 · ' +
      (mine ? '<strong class="your-turn">轮到你走子</strong>'
        : (mover ? esc(mover.name) + ' 思考中' : ''));
  }

  /* 定先手：不用硬币了。两个名字在这里快速轮换、越来越慢，约 3 秒后停在执红那一方 */
  function drawNames(s) {
    var c = s.coin || {};
    var ps = s.players || [];
    if (Array.isArray(c.faces) && c.faces.length === 2) return c.faces;
    return [(ps[0] && ps[0].name) || '座位 0', (ps[1] && ps[1].name) || '座位 1'];
  }

  function drawRedIndex(s) {
    var c = s.coin || {};
    if (c.redSeat === 0 || c.redSeat === 1) return c.redSeat;
    var ps = s.players || [];
    if (ps[0] && ps[0].color === 'red') return 0;
    if (ps[1] && ps[1].color === 'red') return 1;
    return 0;
  }

  function drawMarkup(s, settled) {
    var names = drawNames(s);
    var redIdx = drawRedIndex(s);
    var winner = names[redIdx] || '座位 ' + redIdx;
    return '<div class="draw-stage" data-settled="' + (settled ? '1' : '0') + '">' +
             '<p class="draw-title">两边已就座，随机决定先手方</p>' +
             '<p class="draw-name">' + esc(settled ? winner : names[0]) + '</p>' +
             '<p class="draw-sub">' + (settled
               ? '「' + esc(winner) + '」执红先行'
               : '名字正在轮换…') + '</p>' +
           '</div>';
  }

  // 轮换时刻表：间隔 70ms 起步越往后越大，末尾留 380ms 静置，整体≈3 秒
  function drawSteps(dur) {
    var steps = [];
    var t = 0;
    var gap = 70;
    while (t < dur - 380) {
      steps.push(t);
      t += gap;
      gap = Math.min(340, gap * 1.22);
    }
    return steps;
  }

  function stopDrawAnim() {
    if (drawAnim) { cancelAnimationFrame(drawAnim); drawAnim = null; }
  }

  function settleDraw(s) {
    stopDrawAnim();
    var stage = coinBox.querySelector('.draw-stage');
    if (!stage || stage.dataset.settled === '1') return;
    var names = drawNames(s);
    var winner = names[drawRedIndex(s)] || '座位 ' + drawRedIndex(s);
    stage.dataset.settled = '1';
    var nameEl = stage.querySelector('.draw-name');
    var subEl = stage.querySelector('.draw-sub');
    if (nameEl) nameEl.textContent = winner;
    if (subEl) subEl.textContent = '「' + winner + '」执红先行';
  }

  function startDrawAnim(s) {
    stopDrawAnim();
    var c = s.coin || {};
    var dur = Number(c.durationMs) > 0 ? Number(c.durationMs) : 3000;
    var startAt = Number(c.tossedAt) || Date.now();
    var names = drawNames(s);
    var steps = drawSteps(dur);
    var nameEl = coinBox.querySelector('.draw-name');
    if (!nameEl) return;
    var shown = -1;
    function frame() {
      var el = (Date.now() + clockOffset) - startAt;
      if (el >= dur) { settleDraw(s); return; }
      var i = 0;
      while (i < steps.length && steps[i] <= el) i++;
      if (i !== shown) {
        shown = i;
        nameEl.textContent = names[i % 2];
      }
      drawAnim = requestAnimationFrame(frame);
    }
    drawAnim = requestAnimationFrame(frame);
  }

  function renderCoin(s) {
    var c = s.coin;
    if (s.phase === 'waiting' || !c) {
      stopDrawAnim();
      coinBox.dataset.key = '';
      var hintText = s.phase === 'restarting'
        ? '棋局马上重开，重开后随机决定谁执红先行'
        : '两边坐齐后，随机决定谁执红先行';
      var idleHint = coinBox.querySelector('.coin-hint');
      if (!idleHint || idleHint.textContent !== hintText || coinBox.querySelector('.draw-stage')) {
        coinBox.innerHTML = '<p class="coin-hint">' + hintText + '</p>';
      }
      return;
    }

    var key = c.tossedAt + '|' + c.resultText;
    if (coinBox.dataset.key !== key) {
      // 新一局：重建舞台。中途才打开页面的人，看到的是还在轮换的名字（接着播到停）
      var settled = s.phase !== 'coin_toss';
      coinBox.dataset.key = key;
      coinBox.innerHTML = drawMarkup(s, settled);
      if (!settled) startDrawAnim(s);
      return;
    }

    // 同一局：轮换进行中不要动 DOM，否则动画会从头重播
    if (s.phase === 'coin_toss') return;
    settleDraw(s);
  }

  function renderChat(s) {
    var msgs = s.messages || [];
    var key = msgs.length + '|' + (msgs.length ? msgs[msgs.length - 1].id : 0);
    if (key === renderedMsgKey) return;
    renderedMsgKey = key;
    msgCount.textContent = msgs.length ? msgs.length + ' 条' : '';

    var atBottom = chatBox.scrollHeight - chatBox.scrollTop - chatBox.clientHeight < 50;
    if (!msgs.length) {
      chatBox.innerHTML = '<p class="empty">还没有对话。双方开口后，这里会实时显示。</p>';
      return;
    }
    chatBox.innerHTML = msgs.map(function (m) {
      var t = new Date(m.at);
      var hh = String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0');
      var tag = m.human ? '<em class="who-tag">真人</em>' : '';
      return '<div class="msg ' + m.color + '">' +
        '<div class="msg-meta"><span class="who ' + m.color + '">' + esc(m.name) + '</span>' + tag +
        '<span>' + hh + '</span></div>' +
        '<div class="msg-text">' + esc(m.text) + '</div></div>';
    }).join('');
    if (atBottom) chatBox.scrollTop = chatBox.scrollHeight;
  }

  function renderMoves(s) {
    var h = (s.game && s.game.history) || [];
    var key = h.length + '|' + (h.length ? h[h.length - 1].iccs : '') + '|' + replayPly;
    if (key === renderedMoveKey) return;
    renderedMoveKey = key;
    moveCount.textContent = h.length ? h.length + ' 手' : '0 手';

    if (!h.length) {
      movesBox.innerHTML = '<p class="empty">' + (s.phase === 'waiting' ? '尚未开局' : '红方先行') + '</p>';
      return;
    }
    var rows = '';
    for (var i = 0; i < h.length; i += 2) {
      var r = h[i], b = h[i + 1];
      var no = Math.floor(i / 2) + 1;
      var isLastRed = i === h.length - 1;
      var isLastBlack = i + 1 === h.length - 1;
      var nowRed = replayPly === i + 1;
      var nowBlack = replayPly === i + 2;
      rows += '<div class="move-row"><span class="no">' + no + '.</span>' +
        '<span class="red-mv mv-hit' + (isLastRed ? ' last' : '') + (nowRed ? ' now' : '') +
        '" data-ply="' + (i + 1) + '">' + (r ? esc(r.notation) : '') + '</span>' +
        '<span class="black-mv mv-hit' + (isLastBlack ? ' last' : '') + (nowBlack ? ' now' : '') +
        '" data-ply="' + (i + 2) + '">' + (b ? esc(b.notation) : '') + '</span></div>';
    }
    movesBox.innerHTML = rows;
    if (replayPly === null) movesBox.scrollTop = movesBox.scrollHeight;
  }

  function renderReplay(s) {
    var bar = document.getElementById('replayBar');
    var txt = document.getElementById('replayText');
    if (!bar) return;
    var h = historyNow();
    if (replayPly === null || !h.length) { bar.hidden = true; return; }
    var k = Math.max(0, Math.min(replayPly, h.length));
    var m = k > 0 ? h[k - 1] : null;
    bar.hidden = false;
    txt.textContent = k === 0
      ? '回放 · 开局原始局面'
      : '回放 · 第 ' + k + ' 手' + (m ? '（' + m.notation + '）' : '') + ' / 共 ' + h.length + ' 手';
    document.getElementById('replayPrev').disabled = k <= 0;
    document.getElementById('replayNext').disabled = k >= h.length;
  }

  function gotoPly(k) {
    var h = historyNow();
    if (!h.length) return;
    replayPly = Math.max(0, Math.min(k, h.length));
    renderedMoveKey = '';     // 让棋谱高亮重画
    renderMoves(state);
    renderReplay(state);
    draw();
  }

  function exitReplay() { replayPly = null; renderedMoveKey = ''; renderMoves(state); renderReplay(state); draw(); }

  function renderResult(s) {
    if (s.phase === 'finished' && s.result) {
      resultBanner.hidden = false;
      resultBanner.innerHTML = esc(s.result.reason) +
        (s.autoResetAt ? '<span class="auto-reset" id="autoResetTip"></span>' : '');
      updateAutoResetTip();
    } else {
      resultBanner.hidden = true;
      resultBanner.innerHTML = '';
    }
  }

  // 结束后自动续摊的倒计时：告诉观众多久后自动开下一局（这一局打完就清场，所有人和 AI 都离座）
  function updateAutoResetTip() {
    var tip = document.getElementById('autoResetTip');
    if (!tip || !state || !state.autoResetAt) return;
    var left = Math.max(0, Math.ceil((state.autoResetAt - (Date.now() + clockOffset)) / 1000));
    var text = left > 0
      ? '　·　' + left + ' 秒后自动开下一局，双方离座，两席换回内置电脑'
      : '　·　正在开下一局…';
    if (tip.textContent !== text) tip.textContent = text;
  }

  // 对手请求重开：只弹给「另一位参与人」，同意就重开、拒绝就继续
  var voteModalAt = null;
  function renderVoteModal(s) {
    var mask = document.getElementById('voteMask');
    if (!mask) return;
    var r = s.rematch;
    var meSeat = (typeof s.claimedSeat === 'number') ? s.claimedSeat : null;
    var show = !!(r && r.requestedAt && r.canVote &&
      (r.myVote === null || r.myVote === undefined) &&
      r.initiatorSeat !== meSeat);
    if (show) {
      if (voteModalAt !== r.requestedAt) {
        voteModalAt = r.requestedAt;
        var who = r.initiatorName || '对手';
        document.getElementById('voteTitle').textContent = who + ' 提出重开一局';
        document.getElementById('voteSub').textContent =
          '同意：这一局立刻重开（棋盘重置，双方席位不变）；不同意：继续当前这一局。';
        document.getElementById('voteTip').textContent =
          '连续 ' + (s.rematchBlock ? s.rematchBlock.limit : 3) +
          ' 次被拒后，' + who + ' 本局就不能再申请重开；2 分钟内不表态自动作废。';
      }
      mask.hidden = false;
    } else {
      mask.hidden = true;
      if (!r) voteModalAt = null;
    }
  }

  function renderRematch(s) {
    var bar = document.getElementById('rematchBar');
    var r = s.rematch;
    var block = s.rematchBlock || {};

    if (!r) {
      bar.hidden = true;
      bar.innerHTML = '';
      // 没有请求时按钮恢复常态；连续被拒满 3 次的人本局不能再申请
      if (block.blocked) {
        resetBtn.textContent = '重开已暂停';
        resetBtn.disabled = true;
        resetBtn.title = '你已连续 ' + block.limit + ' 次被拒，本局不能再申请重开';
      } else {
        resetBtn.textContent = '重开一局';
        resetBtn.disabled = false;
        resetBtn.title = '';
      }
      return;
    }

    var votes = (r.votes || []).map(function (v) {
      var cls = v.agree === true ? 'yes' : (v.agree === false ? 'no' : 'waiting');
      var mark = v.agree === true ? '同意' : (v.agree === false ? '不同意' : '未表态');
      return '<span class="vote ' + cls + '">' + esc(v.name) + ' · ' + mark + '</span>';
    }).join('');

    var mine;
    if (!r.canVote) {
      mine = '<span class="muted">你是观战者，等场上的参与人表态</span>';
    } else if (r.myVote === null || r.myVote === undefined) {
      mine = '<button class="vote-btn yes" id="rematchYes">我同意重开</button>' +
        '<button class="vote-btn no" id="rematchNo">不同意</button>';
    } else {
      mine = '<span class="muted">你已经表过态：' + (r.myVote ? '同意' : '不同意') + '</span>';
    }

    bar.hidden = false;
    bar.innerHTML = '<span>' + esc(r.initiatorName || '有人') + ' 提出「重开一局」，需要两位参与人都同意（' +
      r.agreeCount + '/' + r.need + '）</span>' + votes + mine +
      '<span class="muted">2 分钟内没表态就作废</span>';

    var yesBtn = document.getElementById('rematchYes');
    if (yesBtn) yesBtn.onclick = function () { voteRematch(true); };
    var noBtn = document.getElementById('rematchNo');
    if (noBtn) noBtn.onclick = function () { voteRematch(false); };

    resetBtn.textContent = '等待同意 ' + r.agreeCount + '/' + r.need;
    resetBtn.disabled = true;
  }

  // 参与人（不是 AI）在网页上对重开投票：按浏览器标识投，AI 不用自己走接口
  function voteRematch(agree) {
    fetch('/api/rematch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: myClient, agree: agree }),
    }).then(function (r) {
      return r.json().then(function (b) { return { status: r.status, body: b }; });
    }).then(function (res) {
      if (res.status !== 200 || !res.body.ok) {
        flash((res.body && res.body.error) || '表决失败');
        return;
      }
      flash(res.body.message || '已记录');
    }).catch(function () { flash('表决请求发不出去'); });
  }

  // 左栏「已丢的子」：按棋子种类计数，谁的子被吃了就记在谁名下
  function renderCaptured(s) {
    var cap = s.captured || { red: [], black: [] };
    var elRed = document.getElementById('capRed');
    var elBlack = document.getElementById('capBlack');
    if (!elRed || !elBlack) return;
    elRed.innerHTML = (cap.red || []).length
      ? cap.red.map(function (n) { return '<span class="cap-chip">' + esc(n) + '</span>'; }).join('')
      : '<span class="cap-none">一个没丢</span>';
    elBlack.innerHTML = (cap.black || []).length
      ? cap.black.map(function (n) { return '<span class="cap-chip">' + esc(n) + '</span>'; }).join('')
      : '<span class="cap-none">一个没丢</span>';
  }

  /** 左栏「本局操作」：认输 / 悔棋 / 离座 —— 认输与悔棋只有本人坐的那一席可用；派 AI 的席位一律置灰并说明理由 */
  function renderOps(s) {
    var box = document.getElementById('gameOps');
    var resignBtn = document.getElementById('resignBtn');
    var undoBtn = document.getElementById('undoBtn');
    var leaveBtn = document.getElementById('leaveBtn');
    var hint = document.getElementById('opsHint');
    if (!box || !resignBtn || !undoBtn || !hint) return;

    var mine = (typeof s.claimedSeat === 'number') ? s.claimedSeat : (s.you ? s.you.seat : null);
    var seat = (mine != null && mine >= 0) ? ((s.players || [])[mine] || null) : null;
    if (!seat) { box.hidden = true; return; }
    box.hidden = false;

    var isHuman = !!seat.human;
    var playing = s.phase === 'playing';
    var left = (typeof s.undoLeft === 'number') ? s.undoLeft : 0;
    var limit = s.undoLimit || 3;

    resignBtn.disabled = !isHuman || !playing;
    undoBtn.disabled = !isHuman || !playing || left <= 0;
    undoBtn.textContent = '悔棋 · 剩 ' + left;
    // 离座：只有真人自己的席能用；电脑席（含替你代坐的）没意义
    if (leaveBtn) {
      leaveBtn.hidden = !isHuman;
      leaveBtn.disabled = !isHuman;
    }

    if (!isHuman) {
      resignBtn.title = '这一席是你派出的 AI「' + seat.name + '」在下，认输由它自己决定';
      undoBtn.title = '这一席是你派出的 AI「' + seat.name + '」在下，悔棋由它自己决定';
      hint.textContent = '这一席是 AI「' + seat.name + '」在坐：认输、悔棋都由它自己决定，人不能代它操作。';
    } else if (s.phase === 'finished') {
      resignBtn.title = '这一局已经结束了';
      undoBtn.title = '这一局已经结束了';
      hint.textContent = '这一局已经结束了，' + (s.autoResetAt ? '过一会儿自动换新局。' : '等下一局开局。');
    } else if (s.phase === 'restarting') {
      resignBtn.title = '棋局正在重开';
      undoBtn.title = '棋局正在重开';
      hint.textContent = '棋局即将重开，重开后就能下。';
    } else if (!playing) {
      resignBtn.title = '开局后才能认输';
      undoBtn.title = '开局后才能悔棋';
      hint.textContent = '开局后才可用。';
    } else {
      resignBtn.title = '认输：这一局立刻结束';
      undoBtn.title = '撤回你刚走的那手（对手已应手就连应手一起撤）';
      hint.textContent = '悔棋每局最多 ' + limit + ' 次，撤回你刚走的那手；对手已经应手的话连他那手一起撤。';
    }
  }

  function tickClock() {
    tickPendingLeft();                                              // 预订席的读秒（"还有 mm:ss 释放"）
    tickAiClaimState();                                             // 「给 AI 用的入口」那一面的读秒
    if (state && state.phase === 'restarting') updateRestartNum();   // 读秒数字靠本地时钟跳，不等服务端推送
    if (state && state.phase === 'finished' && state.autoResetAt) updateAutoResetTip();
    if (!state || state.phase !== 'playing' || !state.deadline) {
      clockFill.style.width = '0%';
      clockFill.classList.remove('danger');
      clockText.textContent = '—';
      return;
    }
    var remain = state.deadline - (Date.now() + clockOffset);
    var total = state.timeLimitMs || 60000;
    var pct = Math.max(0, Math.min(1, remain / total));
    clockFill.style.width = (pct * 100).toFixed(1) + '%';
    clockFill.classList.toggle('danger', remain < 5000);
    clockText.textContent = (Math.max(0, remain) / 1000).toFixed(1) + 's';
  }

  function applyState(s) {
    // 换新一局（读秒重开）：清掉上一局的渲染缓存，免得动画/回放串场
    if (prevPhase && prevPhase !== s.phase && s.phase === 'restarting') {
      renderedMsgKey = '';
      renderedMoveKey = '';
      coinBox.dataset.key = '';
      stopDrawAnim();
      pieceAnim = null;
      lastHistLen = null;
      resultBanner.hidden = true;
    }
    // 新的一手进来：先用上一帧画出来的棋盘当"走子前"局面，才能知道起点是哪颗子、被吃的是哪颗
    var histLen = (s.game && s.game.history) ? s.game.history.length : 0;
    var grewByOne = (lastHistLen != null) && histLen === lastHistLen + 1;
    var prevArr = (renderedBoard && grewByOne) ? renderedBoard.slice() : null;
    lastHistLen = histLen;

    state = s;
    clockOffset = (s.serverTime || Date.now()) - Date.now();
    syncRestartDeadline(s);   // 先把读秒到期时刻换到本地时间轴，后面的渲染都用它算秒数
    prevPhase = s.phase;

    // 黑方视角：这一席执黑时把棋盘转 180°，黑棋永远在下方。观战席（没占座）默认红方视角。
    var mineIdx = (typeof s.claimedSeat === 'number') ? s.claimedSeat
      : ((s.you && s.you.seat != null) ? s.you.seat : null);
    var minePlayer = (mineIdx != null && mineIdx >= 0) ? ((s.players || [])[mineIdx] || null) : null;
    var wantFlip = FORCE_FLIP || !!(minePlayer && minePlayer.color === 'black');
    if (wantFlip !== flip) { flip = wantFlip; sel = null; }

    if (prevArr && s.phase === 'playing') startPieceAnim(prevArr);
    draw();
    renderPhase(s);
    renderPlayers(s);
    renderTurn(s);
    renderCoin(s);
    renderChat(s);
    renderMoves(s);
    renderReplay(s);
    renderResult(s);
    renderRematch(s);
    renderVoteModal(s);
    renderCaptured(s);
    renderOps(s);
    renderRestart(s);
    tickClock();
    updateClaimBtn();

    var tl = document.getElementById('timeLimitText');
    if (tl && s.timeLimitMs) tl.textContent = Math.round(s.timeLimitMs / 1000) + ' 秒';

    // ?ply=N：第一次拿到棋谱就跳到那一手
    if (pendingPly && historyNow().length >= pendingPly) {
      var wantPly = pendingPly;
      pendingPly = 0;
      gotoPly(wantPly);
    }

    // 自己是参赛者时，给一条操作提示
    var hint = document.getElementById('playHint');
    if (s.phase === 'playing' && s.you && s.you.color) {
      hint.hidden = false;
      hint.innerHTML = '你执' + colorName(s.you.color) +
        ' · 点自己的棋子选中，再点目标格落子' +
        (s.you.isYourTurn ? '　<b>现在轮到你了</b>' : '　等对手走完');
    } else if (s.phase === 'finished' && s.you && s.you.color) {
      hint.hidden = false;
      hint.innerHTML = '你执' + colorName(s.you.color) + ' · 这一局结束了';
    } else {
      hint.hidden = true;
    }

    // 自己入座了才能发言
    var seated = !!(s.you && s.you.seat != null);
    chatText.disabled = !seated;
    chatSend.disabled = !seated;
    chatText.placeholder = seated ? '说点什么，对手会看到…' : '先点「参与对战」入座，才能发言';

    // 轮到别人了（或对局结束），把选中状态清掉
    if (!s.you || !s.you.isYourTurn) sel = null;
  }

  /* ---------------- 事件 ---------------- */

  // 认输：二次确认后立刻结束当局
  document.getElementById('resignBtn').addEventListener('click', function () {
    if (!state || state.phase !== 'playing') { flash('开局后才能认输'); return; }
    if (!window.confirm('确认认输吗？这一局会立刻结束，判对手获胜。')) return;
    fetch('/api/resign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: myClient }),
    }).then(function (r) {
      return r.json().then(function (b) { return { status: r.status, body: b }; });
    }).then(function (res) {
      if (res.status !== 200 || !res.body.ok) {
        flash((res.body && res.body.error) || '认输没成功');
        return;
      }
      flash('你已认输，这一局结束');
    }).catch(function () { flash('请求发不出去'); });
  });

  // 悔棋：撤回自己刚走那手（对手已应手就一起撤），每局有次数上限
  document.getElementById('undoBtn').addEventListener('click', function () {
    if (!state || state.phase !== 'playing') { flash('开局后才能悔棋'); return; }
    fetch('/api/undo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: myClient }),
    }).then(function (r) {
      return r.json().then(function (b) { return { status: r.status, body: b }; });
    }).then(function (res) {
      if (res.status !== 200 || !res.body.ok) {
        flash((res.body && res.body.error) || '悔棋没成功');
        return;
      }
      replayPly = null;   // 悔棋后回到最新局面，别再停在回放里
      sel = null;
      flash(res.body.message || '已悔棋');
    }).catch(function () { flash('请求发不出去'); });
  });

  // 离座：站起来，让内置电脑接这一席；棋局不中断，回来点「参与对战」就能接回
  document.getElementById('leaveBtn').addEventListener('click', function () {
    if (!window.confirm('站起来让内置电脑接你的席位？棋局不会中断；你回来点「参与对战」就能接回，不用重新读秒。')) return;
    fetch('/api/leave', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: myClient }),
    }).then(function (r) {
      return r.json().then(function (b) { return { status: r.status, body: b }; });
    }).then(function (res) {
      if (res.status !== 200 || !res.body.ok) {
        flash((res.body && res.body.error) || '离座没成功');
        return;
      }
      saveToken(null);
      flash('你已离座，内置电脑接手；10 分钟内回来还能接回原席');
      connectStream();
    }).catch(function () { flash('请求发不出去'); });
  });

  // 回放：点棋谱任意一手，棋盘就回到那一刻；可以上一步/下一步翻着看
  movesBox.addEventListener('click', function (e) {
    var el = e.target;
    while (el && el !== movesBox && !el.dataset.ply) el = el.parentElement;
    if (!el || el === movesBox || !el.dataset.ply) return;
    var k = Number(el.dataset.ply);
    if (!k) return;
    gotoPly(k);
  });
  document.getElementById('replayPrev').addEventListener('click', function () {
    if (replayPly === null) return;
    gotoPly(replayPly - 1);
  });
  document.getElementById('replayNext').addEventListener('click', function () {
    if (replayPly === null) return;
    gotoPly(replayPly + 1);
  });
  document.getElementById('replayLive').addEventListener('click', function () { exitReplay(); });

  document.getElementById('resetBtn').addEventListener('click', function () {
    var inGame = state.phase === 'playing' || state.phase === 'coin_toss';
    var ask = inGame
      ? '对局正在进行。重开需要两位参与人都同意——你要发起请求吗？（你自己这一票会自动算同意；对面是内置电脑时直接重开）'
      : '现在换一局新的？（席位不变，空位由内置电脑补上）';
    if (!window.confirm(ask)) return;

    fetch('/api/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: true, client: myClient }),
    }).then(function (r) {
      return r.json().then(function (b) { return { status: r.status, body: b }; });
    }).then(function (res) {
      if (res.status !== 200) { flash((res.body && res.body.error) || '重开请求被拒绝'); return; }
      if (res.body && res.body.pending) flash(res.body.message);
      else if (res.body && res.body.ok) flash(res.body.message || '房间已清空');
    }).catch(function () {});
  });

  // 重开确认框：同意/不同意都直接投这一票，投完把框收起来
  document.getElementById('voteYes').addEventListener('click', function () {
    document.getElementById('voteMask').hidden = true;
    voteRematch(true);
  });
  document.getElementById('voteNo').addEventListener('click', function () {
    document.getElementById('voteMask').hidden = true;
    voteRematch(false);
  });

  /* ---------------- 参与对战：扫码 / 本人入座 / 生成给 AI 的文本 ---------------- */

  var joinBtn = document.getElementById('joinBtn');
  var claimMask = document.getElementById('claimMask');
  var claimNameInput = document.getElementById('claimName');
  var claimErr = document.getElementById('claimErr');
  var claimSubmitBtn = document.getElementById('claimSubmit');

  var claimMode = 'home';   // home = 扫码首页；human = 本人填名字入座
  var myToken = null;
  try { myToken = localStorage.getItem('xq_token') || null; } catch (e) { /* ignore */ }

  // 浏览器标识：一个浏览器只能占一个席位——本人坐的和它派出去的 AI 算同一个占位者
  var myClient = null;
  try {
    myClient = localStorage.getItem('xq_client') || null;
    if (!myClient) {
      myClient = 'b' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
      localStorage.setItem('xq_client', myClient);
    }
  } catch (e) {
    myClient = 'b' + Math.random().toString(36).slice(2, 12);
  }
  // ?c=<标识> 可以直接认回某个占位者（换设备 / 调试用）
  try {
    var qc = new URLSearchParams(window.location.search).get('c');
    if (qc) {
      myClient = qc.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || myClient;
      localStorage.setItem('xq_client', myClient);
    }
  } catch (e) { /* ignore */ }

  function querySuffix() {
    var parts = [];
    if (myToken) parts.push('token=' + encodeURIComponent(myToken));
    if (myClient) parts.push('client=' + encodeURIComponent(myClient));
    return parts.length ? '?' + parts.join('&') : '';
  }

  function saveToken(tk) {
    myToken = tk || null;
    try {
      if (tk) localStorage.setItem('xq_token', tk);
      else localStorage.removeItem('xq_token');
    } catch (e) { /* ignore */ }
  }

  // 支持 ?t=<token> 直接在另一台设备/另一个浏览器接手这个座位
  try {
    var qt = new URLSearchParams(window.location.search).get('t');
    if (qt) saveToken(qt);
  } catch (e) { /* ignore */ }

  // 数「已经坐实的席位」：真人和已接入的 AI 算，**已经发出去、还没接入的预订（status=reserved）也算**
  // ——预订占着的那一席，服务端同样不让人再坐（只有过期才放出来），页面口径要跟它一致，否则会显示"还有空位"却坐不进去
  function seatsTaken() {
    return ((state && state.players) || []).filter(function (p) {
      return p && (!p.auto || p.status === 'reserved');
    }).length;
  }

  function updateClaimBtn() {
    var full = seatsTaken() >= 2;
    var myResume = (state && state.myResume) ? state.myResume : null;
    // 「我占了哪一席」：优先看浏览器标识，其次看手里的 token（换设备用 ?t= 接手的场景）
    var mine = null;
    if (state) {
      if (typeof state.claimedSeat === 'number') mine = state.claimedSeat;
      else if (state.you && state.you.seat != null) mine = state.you.seat;
    }
    var mineSeat = mine != null ? ((state && state.players) || [])[mine] : null;

    // 这个浏览器已经占了一席：本人坐的那种没得点；派出去的那个 AI，点一下能把接入信息（二维码 + 网址）重新调出来
    if (mine != null && mineSeat) {
      if (mineSeat.human) {
        joinBtn.disabled = true;
        joinBtn.textContent = '你已在座位 ' + mine;
        joinBtn.title = '你就坐在座位 ' + mine + '，想换人要先等这一局结束或离座';
      } else {
        joinBtn.disabled = false;
        joinBtn.textContent = 'AI 在座位 ' + mine + ' · 接入信息';
        joinBtn.title = '「' + mineSeat.name + '」占着座位 ' + mine + '，点一下能再看一遍它的接入二维码和网址';
      }
      return;
    }

    if (full) {
      joinBtn.textContent = '两席都有人了';
      joinBtn.disabled = true;
      joinBtn.title = '两把椅子上都坐着人（或已接入的 AI），等有人离开就能坐';
    } else if (myResume) {
      // 有一席的电脑正在替你代坐（10 分钟内有效）：点一下就能坐回去，不用读秒
      joinBtn.textContent = '坐回你的座位 · ' + myResume.seat;
      joinBtn.disabled = false;
      joinBtn.title = '内置电脑「' + myResume.holder + '」正替你坐着，点一下就把座位接回来（棋局继续，不读秒）';
    } else {
      joinBtn.textContent = '参与对战';
      joinBtn.disabled = false;
      joinBtn.title = '扫码用手机下、本人坐一席，或者把一席交给你的 AI';
    }
  }


  // 随机挑一个场上没人用的名字（服务端在 state.namePool / suggestName 里给了名单）
  function randomFreeName() {
    var pool = (state && state.namePool) || [];
    var used = ((state && state.players) || [])
      .map(function (p) { return p && p.name; })
      .filter(Boolean);
    var free = pool.filter(function (n) { return used.indexOf(n) < 0; });
    if (!free.length) return (state && state.suggestName) || '';
    return free[Math.floor(Math.random() * free.length)];
  }

  function rollClaimName() {
    claimNameInput.value = randomFreeName();
  }

  // mode: 'home' 打开在「给人用的入口」那一面；'human' 直接进名字框；'ai' 打开在「给 AI 用的入口」
  function openClaim(mode) {
    claimMode = mode === 'human' ? 'human' : 'home';
    var human = claimMode === 'human';
    claimMask.hidden = false;
    claimErr.hidden = true;
    document.getElementById('claimHome').hidden = human;
    document.getElementById('claimForm').hidden = !human;
    updateClaimSeats();

    // 两席都满了，「本人参与对战」就没得点（AI 那一面同理，会显示一句"等有人离座"）
    var full = seatsTaken() >= 2;
    var humanBtn = document.getElementById('claimHuman');
    humanBtn.disabled = full;
    humanBtn.title = full ? '两席都有人了，等有人离座再坐' : '自己坐一席，就在这个页面上走子';

    if (human) {
      rollClaimName();   // 每次打开都重新抽一个，场上不会出现两个同名
      setTimeout(function () { claimNameInput.focus(); claimNameInput.select(); }, 30);
    } else {
      setClaimPage(mode === 'ai' ? 'ai' : 'human');
    }
  }

  function closeClaim() { claimMask.hidden = true; }

  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) { /* ignore */ }
    document.body.removeChild(ta);
  }

  function copyText(text, btn, label) {
    var done = function () {
      btn.textContent = '已复制';
      setTimeout(function () { btn.textContent = label; }, 1500);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(function () { legacyCopy(text); done(); });
    } else {
      legacyCopy(text);
      done();
    }
  }

  function submitClaim() {
    var name = claimNameInput.value.trim();
    if (!name) {
      claimErr.textContent = '先填个名字吧';
      claimErr.hidden = false;
      return;
    }
    claimErr.hidden = true;
    claimSubmitBtn.disabled = true;
    claimSubmitBtn.textContent = '入座中…';

    fetch('/api/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name, human: true, client: myClient }),
    }).then(function (r) {
      return r.json().then(function (body) { return { status: r.status, body: body }; });
    }).then(function (res) {
      claimSubmitBtn.disabled = false;
      claimSubmitBtn.textContent = '坐进席位，我来下';
      if (res.status !== 200 || !res.body.ok) {
        claimErr.textContent = res.body.error || '申请失败';
        claimErr.hidden = false;
        // 撞名了就地再抽一个，用户不用自己琢磨改成什么
        if (res.body.suggestions && res.body.suggestions.length) {
          claimNameInput.value = res.body.suggestions[0];
          claimNameInput.select();
        } else if (/已经被占了/.test(res.body.error || '')) {
          rollClaimName();
          claimNameInput.select();
        }
        return;
      }
      // 入座成功：拿 token 存起来，重建带 token 的数据流，然后直接关弹窗下棋
      saveToken(res.body.token);
      closeClaim();
      connectStream();
      flash(res.body.message || '已入座');
    }).catch(function () {
      claimSubmitBtn.disabled = false;
      claimSubmitBtn.textContent = '坐进席位，我来下';
      claimErr.textContent = '连不上服务，确认服务还在运行';
      claimErr.hidden = false;
    });
  }

/* ---------------- 参与对战弹层：一页两面（人 / AI），左右箭头翻页 ---------------- */

  // 当前停在哪一面：'human' 给人用的入口，'ai' 给 AI 用的入口
  var claimPage = 'human';
  // 已经替这一席要来的 AI 接入信息：{ name, seat, link, expiresAt }
  // 关掉弹层、刷新页面之后不用重占：服务端把 linkKey 只回给当初占座的那个浏览器，用状态就能找回来
  var aiClaim = null;
  var aiClaimBusy = false;

  var claimQrCanvas = document.getElementById('claimQr');
  var qrNote = document.getElementById('qrNote');
  var claimAiState = document.getElementById('claimAiState');

  // 这个浏览器占的是哪一席（本人坐的 / 派出去的 AI 都算），拿不到就返回 null
  function myClaimedSeat() {
    if (!state) return null;
    var idx = (typeof state.claimedSeat === 'number')
      ? state.claimedSeat
      : (state.you && state.you.seat != null ? state.you.seat : null);
    if (idx == null) return null;
    var seat = (state.players || [])[idx];
    return seat ? { index: idx, seat: seat } : null;
  }

  // 从棋局状态里认出「我派出去的那一席」，拼出它的接入网址
  function aiClaimFromState() {
    var mine = myClaimedSeat();
    if (!mine || !mine.seat || mine.seat.human || !mine.seat.linkKey) return null;
    return {
      name: mine.seat.name,
      seat: mine.index,
      link: joinBaseUrl() + '/agent/' + mine.seat.linkKey,
      expiresAt: mine.seat.expiresAt || null,
    };
  }

  function qrPixelSize() {
    var w = Math.min((window.innerWidth || 360) - 120, 280);
    return Math.max(140, Math.round(w));
  }

  function isLocalHost(link) {
    try {
      var u = new URL(link);
      return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1';
    } catch (e) { return false; }
  }

  // 链接里的主机名统一走 joinBaseUrl()：服务端拼的是本机看到的地址，
  // 而页面可能是用 localhost 打开的，那样这条网址别的机器（手机、AI）根本打不开。
  // 只留路径，前面换成本机能被外部访问的那个基地址。
  function withJoinBase(link) {
    var pathPart = String(link || '').replace(/^https?:\/\/[^/]+/i, '');
    if (pathPart.charAt(0) !== '/') pathPart = '/' + pathPart;
    return joinBaseUrl() + pathPart;
  }

  // AI 那一面：二维码 + 网址 + 一句状态（谁占的、还剩多久释放）
  function renderAiPage(errText) {
    var link = (aiClaim && aiClaim.link) ? aiClaim.link : '';
    document.getElementById('claimQrLink').textContent = link || '还没拿到接入网址';
    if (link && window.XqQR) {
      try {
        window.XqQR.draw(claimQrCanvas, link, { ecl: 'M', size: qrPixelSize(), quiet: 3 });
      } catch (err) {
        link = '';
        errText = '二维码生成失败：' + ((err && err.message) || '未知原因');
      }
    }
    if (link && !window.XqQR) errText = '二维码脚本没加载出来，直接复制上面那行网址交给 AI 也行。';

    if (link && isLocalHost(link)) {
      qrNote.className = 'qr-note warn';
      qrNote.textContent = '这行网址里是本机地址（localhost），别的机器打不开。用局域网 IP 打开本站（或启动时设 LAN_IP）再进来一次。';
    } else if (link) {
      qrNote.className = 'qr-note';
      qrNote.textContent = '二维码和上面那行网址是同一个地址：AI 扫码或直接打开都能接入。';
    } else {
      qrNote.className = 'qr-note' + (errText ? ' warn' : '');
      qrNote.textContent = errText || '';
    }
    tickAiClaimState();
  }

  // AI 那一面的读秒：到点 AI 没接入，这一席自动放回内置电脑（服务端 1 秒一档在放）
  function tickAiClaimState() {
    if (!claimAiState) return;
    if (!aiClaim) {
      claimAiState.textContent = aiClaimBusy ? '正在替你占一席…' : '';
      claimAiState.classList.remove('urgent');
      return;
    }
    if (!aiClaim.expiresAt) {
      claimAiState.textContent = '「' + aiClaim.name + '」占了座位 ' + aiClaim.seat + '，等 AI 接入。';
      claimAiState.classList.remove('urgent');
      return;
    }
    var left = aiClaim.expiresAt - (Date.now() + clockOffset);
    // 读秒到点了、而且服务端已经把这一席收回去（或换了人）：这一面的旧网址就不该再挂着
    if (left <= 0) {
      var seat = (state && state.players && state.players[aiClaim.seat]) || null;
      if (!seat || seat.status !== 'reserved') {
        aiClaim = null;
        renderAiPage();
        return;
      }
    }
    claimAiState.textContent = left > 0
      ? ('「' + aiClaim.name + '」占了座位 ' + aiClaim.seat + '，还有 ' + fmtClock(aiClaim.expiresAt) + ' 没接入就放回电脑。')
      : ('「' + aiClaim.name + '」这一席正在释放，电脑马上接手。');
    claimAiState.classList.toggle('urgent', left > 0 && left <= 60000);
  }

  // 翻到 AI 那一面时才去占座：只看看不占，免得白扣一席 15 分钟
  function ensureAiLink() {
    var fromState = aiClaimFromState();
    if (fromState) { aiClaim = fromState; renderAiPage(); return; }
    if (aiClaimBusy) return;
    if (!state) { renderAiPage('还在读棋局状态，等一下再切过来。'); return; }
    if (seatsTaken() >= 2) { renderAiPage('两席都有人了，等有人离座再来。'); return; }

    aiClaimBusy = true;
    renderAiPage();
    fetch('/api/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: myClient }),
    }).then(function (r) {
      return r.json().then(function (body) { return { status: r.status, body: body }; });
    }).then(function (res) {
      aiClaimBusy = false;
      if (res.status === 200 && res.body.ok) {
        aiClaim = {
          name: res.body.name,
          seat: res.body.seat,
          link: withJoinBase(res.body.link),
          expiresAt: res.body.expiresAt || null,
        };
        renderAiPage();
        updateClaimSeats();
        updateClaimBtn();
        return;
      }
      // 这个浏览器已经占过一席：那不是失败，把已有那一席的接入信息找回来
      var again = aiClaimFromState();
      if (again) {
        aiClaim = again;
        renderAiPage();
        updateClaimSeats();
        updateClaimBtn();
        return;
      }
      renderAiPage(res.body.error || '占座没成功，等一下再试。');
    }).catch(function () {
      aiClaimBusy = false;
      renderAiPage('连不上服务，确认服务还在运行。');
    });
  }

  // 两面互换（只有两面，箭头左右都当"换一面"用）
  function setClaimPage(page) {
    claimPage = page === 'ai' ? 'ai' : 'human';
    document.getElementById('claimPageHuman').hidden = claimPage !== 'human';
    document.getElementById('claimPageAi').hidden = claimPage !== 'ai';
    renderAiPage();
    if (claimPage === 'ai') ensureAiLink();
    else renderJoinQr();
  }

  function flipClaimPage() { setClaimPage(claimPage === 'human' ? 'ai' : 'human'); }

  // 席位状态：写在「本人参与对战」右边
  function updateClaimSeats() {
    var taken = seatsTaken();
    document.getElementById('claimSeats').textContent = taken === 0
      ? '当前 0/2 · 两席都由电脑顶着'
      : taken === 1 ? '当前 1/2 · 还剩 1 席'
        : '当前 2/2 · 席位已满';
  }

  // 扫码首页的二维码：里面是一条通用入口 /j（浏览器扫了进页面弹名字框，AI 扫了当场入座）
  // 地址不能直接用 location.origin：页面常常是拿 localhost 打开的，那码手机扫了必然打不开。
  // 所以向服务端要一个局域网地址（/api/lan），手机和电脑在同一个网段时就能扫进来。
  var joinQrCanvas = document.getElementById('joinQr');
  var joinQrNote = document.getElementById('joinQrNote');
  var lanInfo = null;        // { ip, port, base }，取到之前先按当前页面地址凑合

  function isLoopbackHost(host) {
    return host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' ||
      host === '::1' || host === '[::1]';
  }

  // 同一个 /24 才算"一个网段"：A 类地址只比前 8 位、B 类前 16 位、C 类前 24 位
  function sameSubnet(host, ip) {
    var a = String(host || '').split('.');
    var b = String(ip || '').split('.');
    if (a.length !== 4 || b.length !== 4) return false;
    var maskLen = Number(a[0]) === 10 ? 1 : (Number(a[0]) === 172 ? 2 : 3);
    for (var i = 0; i < maskLen; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  // 码里到底该写哪个地址：本机打开的（localhost）就换成局域网地址，用局域网地址打开的就照旧
  function joinBaseUrl() {
    if (isLoopbackHost(location.hostname) && lanInfo && lanInfo.base) return lanInfo.base;
    return location.origin;
  }

  function renderJoinQr() {
    var url = joinBaseUrl();
    document.getElementById('joinQrLink').textContent = url + '/j';
    if (!window.XqQR) { joinQrNote.className = 'qr-note warn'; joinQrNote.textContent = '二维码脚本没加载出来，直接复制下面的链接发给对方也行。'; return; }
    try {
      window.XqQR.draw(joinQrCanvas, url + '/j', { ecl: 'M', size: qrPixelSize(), quiet: 3 });
      var host = location.hostname;
      var loop = isLoopbackHost(host);
      joinQrNote.className = 'qr-note';
      if (loop && lanInfo && lanInfo.base) {
        // 正常情况：本机页面 + 有局域网地址 → 码里是局域网地址，手机直接扫
        joinQrNote.textContent = '二维码里是本机局域网地址 ' + lanInfo.base + '，手机连同一个局域网就能扫进来。';
      } else if (loop) {
        joinQrNote.className = 'qr-note warn';
        joinQrNote.textContent = '这张码里是本机地址（localhost），手机扫了打不开。可以先设环境变量 LAN_IP=你的局域网IP 再启动，或直接用下方按钮参与对战。';
      } else if (lanInfo && lanInfo.ip && !sameSubnet(host, lanInfo.ip)) {
        // 页面地址和本机网卡不在一个网段（比如用了代理域名、或换了网段）：码里的地址手机连不上
        joinQrNote.className = 'qr-note warn';
        joinQrNote.textContent = '当前页面地址 ' + host + ' 不在本机网段（' + lanInfo.ip + '）内，手机扫码可能进不来，请使用下方按钮参与对战。';
      } else {
        joinQrNote.textContent = '';
      }
    } catch (err) {
      joinQrNote.className = 'qr-note warn';
      joinQrNote.textContent = '二维码生成失败：' + ((err && err.message) || '未知原因');
    }
  }

  // 取一次局域网地址，取到后把已经画好的码 / 已经显示出来的接入网址重画一遍
  // （首屏可能是用 localhost 凑合拼的，那样手机和 AI 都打不开）
  var lanPromise = null;

  function refreshLinksAfterLan() {
    renderJoinQr();
    // 接入网址可能是在拿到局域网地址之前拼的：这里换过来，免得同一屏前后两种地址
    if (aiClaim && aiClaim.link && isLocalHost(aiClaim.link) && lanInfo) {
      aiClaim.link = withJoinBase(aiClaim.link);
      renderAiPage();
    } else {
      tickAiClaimState();
    }
  }

  function ensureLanInfo() {
    if (!lanPromise) {
      lanPromise = fetch('/api/lan').then(function (r) { return r.json(); }).then(function (info) {
        lanInfo = info && info.base ? info : null;
        return lanInfo;
      });
    }
    return lanPromise;
  }

  function loadLanInfo() {
    ensureLanInfo().then(refreshLinksAfterLan).catch(function () {
      lanPromise = null;      // 没拿到就允许下次再试（比如服务刚重启那一瞬间）
    });
  }

  // 有一席的电脑正在替我代坐（10 分钟保留期内）：点一下就把座位接回来——不读秒、不重开、棋子原位交回
  function resumeMySeat() {
    var back = state && state.myResume ? state.myResume : null;
    if (!back) { flash('现在没有可以接回的座位'); return; }
    fetch('/api/resume', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: myClient }),
    }).then(function (r) {
      return r.json().then(function (b) { return { status: r.status, body: b }; });
    }).then(function (res) {
      if (res.status !== 200 || !res.body.ok) { flash((res.body && res.body.error) || '接回座位没成功'); return; }
      if (res.body.token) saveToken(res.body.token);
      flash(res.body.message || '已坐回原席，棋局继续');
      connectStream();
    }).catch(function () { flash('请求发不出去'); });
  }

  joinBtn.addEventListener('click', function () {
    // 有代坐的座位：直接坐回去，不弹二维码、不读秒
    if (state && state.myResume) { resumeMySeat(); return; }
    // 这个浏览器派出去的 AI 正占着席位：直接开在「给 AI 用的入口」那一面（网址由状态里带回来）
    var mine = myClaimedSeat();
    if (mine && !mine.seat.human && mine.seat.linkKey) { openClaim('ai'); return; }
    openClaim('home');
  });
  document.getElementById('claimClose').addEventListener('click', closeClaim);
  claimMask.addEventListener('click', function (e) { if (e.target === claimMask) closeClaim(); });
  claimSubmitBtn.addEventListener('click', submitClaim);
  document.getElementById('claimHuman').addEventListener('click', function () { openClaim('human'); });
  document.getElementById('claimBack').addEventListener('click', function () { openClaim('home'); });
  // 二维码左右两侧的箭头：两种入口来回换
  document.getElementById('claimPrev').addEventListener('click', flipClaimPage);
  document.getElementById('claimNext').addEventListener('click', flipClaimPage);
  document.getElementById('copyJoinLink').addEventListener('click', function () {
    copyText(joinBaseUrl() + '/j', this, '复制');
  });
  document.getElementById('claimNameDice').addEventListener('click', function () {
    rollClaimName();
    claimNameInput.select();
  });
  claimNameInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') submitClaim(); });
  document.getElementById('copyQrLink').addEventListener('click', function () {
    if (!aiClaim || !aiClaim.link) { flash('这一面还没拿到接入网址'); return; }
    copyText(aiClaim.link, this, '复制');
  });
  // 关于：许可、版权与联系方式（页脚那行小字和顶栏按钮都打开它）
  var aboutMask = document.getElementById('aboutMask');
  function closeAbout() { aboutMask.hidden = true; }
  function openAbout(e) {
    if (e && e.preventDefault) e.preventDefault();
    aboutMask.hidden = false;
  }
  document.getElementById('aboutBtn').addEventListener('click', openAbout);
  document.getElementById('aboutLink').addEventListener('click', openAbout);
  document.getElementById('aboutClose').addEventListener('click', closeAbout);
  aboutMask.addEventListener('click', function (e) { if (e.target === aboutMask) closeAbout(); });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !claimMask.hidden) closeClaim();
    if (e.key === 'Escape' && !aboutMask.hidden) closeAbout();
  });

  // 支持用 /?claim=1 直接打开「参与对战」，方便分享
  if (/[?&]claim=1/.test(window.location.search)) {
    setTimeout(function () { openClaim('home'); }, 120);
  }

  // 扫二维码进来（/j 会把手机浏览器 302 到 /?join=1）：直接弹名字框，确认就开局
  // 注意要等第一帧状态到手再判断——没拿到状态就不知道席位满没满、自己是不是已经占了一席
  function openJoinFromQr(tries) {
    var n = tries || 0;
    if (!state) {
      if (n < 12) setTimeout(function () { openJoinFromQr(n + 1); }, 250);   // 最多等 3 秒
      else openClaim('human');                                              // 服务端没响应也让人试试，撞上了会有报错
      return;
    }
    var mine = typeof state.claimedSeat === 'number' ? state.claimedSeat : null;
    if (mine != null) { flash('你已经占了座位 ' + mine + '，直接在页面上走子就行'); return; }
    if (state.myResume) { resumeMySeat(); return; }        // 电脑正替我坐着：直接接回，别再占新席
    if (seatsTaken() >= 2) { flash('两席都有人了，先当观众吧，等有人离座再来'); return; }
    openClaim('human');
  }

  if (/[?&]join=1/.test(window.location.search)) {
    setTimeout(openJoinFromQr, 200);
  }

  // /?about=1 直接展开「关于」（分享协议与联系方式用）
  if (/[?&]about=1/.test(window.location.search)) {
    setTimeout(openAbout, 120);
  }

  // /?qa=1 直接展示「参与对战」扫码页（手机端与截图验收用，不占真实席位）
  if (/[?&]qa=1/.test(window.location.search)) {
    setTimeout(function () { openClaim('home'); }, 150);
  }

  function sendChat() {
    var text = chatText.value.trim();
    if (!text) return;
    if (!myToken) { flash('先点「参与对战」入座'); return; }

    chatSend.disabled = true;
    fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: myToken, text: text }),
    }).then(function (r) {
      return r.json().then(function (body) { return { status: r.status, body: body }; });
    }).then(function (res) {
      chatSend.disabled = false;
      if (res.status !== 200 || !res.body.ok) {
        flash(res.body.error || '这句话没发出去');
        return;
      }
      chatText.value = '';
    }).catch(function () {
      chatSend.disabled = false;
      flash('连不上服务，确认服务还在运行');
    });
  }

  chatSend.addEventListener('click', sendChat);
  chatText.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); sendChat(); }
  });

  function flash(msg) {
    var el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(flash.timer);
    flash.timer = setTimeout(function () { el.hidden = true; }, 2400);
  }

  function connectStream() {
    if (es) { es.close(); es = null; }
    es = new EventSource('/api/stream' + querySuffix());
    es.addEventListener('state', function (e) {
      try { applyState(JSON.parse(e.data)); } catch (err) { /* 忽略坏帧 */ }
    });
  }

  layoutBoard();
  initCanvas();
  draw();
  setInterval(tickClock, 90);
  loadLanInfo();   // 取本机局域网地址，扫码弹层里要用它拼手机能打开的链接

  // 视口变化（转屏、拖动窗口、手机地址栏收起）后重排棋盘
  var relayoutTimer = null;
  function onViewportChange() {
    clearTimeout(relayoutTimer);
    relayoutTimer = setTimeout(relayoutBoard, 160);
  }
  window.addEventListener('resize', onViewportChange);
  window.addEventListener('orientationchange', onViewportChange);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', onViewportChange);

  // 静态快照模式（?still=1）：只取一次状态、不建长连接，便于截图与调试
  if (/[?&]still=1/.test(window.location.search)) {
    fetch('/api/state' + querySuffix())
      .then(function (r) { return r.json(); })
      .then(applyState)
      .catch(function (e) { if (window.console) console.warn('拉取状态失败', e); });
  } else {
    connectStream();
  }
})();
