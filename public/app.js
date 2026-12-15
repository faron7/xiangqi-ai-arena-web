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
      var sub;
      if (isAuto) {
        sub = '座位 ' + i + ' · ' + (holding ? '电脑替你下着（你回来就交回）' : '内置电脑');
      } else if (reserved) {
        sub = '座位 ' + i + ' · 等待接入';
      } else if (iAmHere) {
        sub = '座位 ' + i + ' · 就是你';
      } else if (myClaim) {
        sub = '座位 ' + i + ' · 你派出的 AI';
      } else {
        sub = '座位 ' + i + ' · ' + (p.human ? '真人' : 'AI');
      }
      var colorTag = p.color ? colorName(p.color) : (p.human ? '真人' : 'AI');
      var tagText = isAuto
        ? (holding ? '代坐' : '电脑')
        : (reserved ? '待接入' : (iAmHere ? '你 · ' + colorTag : colorTag));
      card.classList.toggle('auto-seat', isAuto);
      card.innerHTML =
        '<div class="avatar ' + c + '">' + esc(p.name.slice(0, 1)) + '</div>' +
        '<div class="pinfo"><strong>' + esc(p.name) + '</strong>' +
        '<span class="muted">' + sub + '</span></div>' +
        '<div class="side-tag ' + c + '">' + tagText + '</div>';
    }
  }

  function renderPhase(s) {
    var text = '等待中';
    var cls = '';
    if (s.phase === 'restarting') {
      var left = s.restart ? Math.max(1, Math.ceil(s.restart.leftMs / 1000)) : 0;
      text = 'N 秒后开局'.replace('N', left);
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

  /* 有人坐下：中间弹一条「XXX 已坐下，棋局 N 秒后自动重开」+ 倒计时 */
  function renderRestart(s) {
    var mask = document.getElementById('restartMask');
    var title = document.getElementById('restartTitle');
    var sub = document.getElementById('restartSub');
    if (!mask) return;
    if (!s || !s.restart) { mask.hidden = true; return; }
    mask.hidden = false;
    var secs = Math.max(1, Math.ceil((s.restart.leftMs || 0) / 1000));
    var who = s.restart.name || '';
    title.textContent = who ? ('「' + who + '」已坐下') : '棋局即将重开';
    sub.innerHTML = '棋局 <b class="restart-count">' + secs + '</b> 秒后自动重开，' +
      (s.restart.human ? '电脑让位，' : '') + '换上新阵容接着下';
  }

  function renderTurn(s) {
    var iAmSeated = !!(s.you && s.you.seat != null);
    if (s.phase === 'restarting') {
      var left = s.restart ? Math.max(1, Math.ceil(s.restart.leftMs / 1000)) : 0;
      turnInfo.innerHTML = '<span class="dot"></span>' +
        (s.restart && s.restart.name
          ? '「' + esc(s.restart.name) + '」已坐下 · <strong>' + left + ' 秒后自动重开</strong>'
          : '棋局即将重开 · <strong>' + left + ' 秒</strong>');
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

  // 结束后自动续摊的倒计时：告诉观众多久后自动开下一局（席位不变）
  function updateAutoResetTip() {
    var tip = document.getElementById('autoResetTip');
    if (!tip || !state || !state.autoResetAt) return;
    var left = Math.max(0, Math.ceil((state.autoResetAt - (Date.now() + clockOffset)) / 1000));
    var text = left > 0
      ? '　·　' + left + ' 秒后自动开下一局（还是这两位）'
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

  // 只有"真人/接入的 AI"才占座；内置电脑占着的席位随时可以接手
  function seatsTaken() {
    return ((state && state.players) || []).filter(function (p) { return p && !p.auto; }).length;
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

    // 这个浏览器已经占了一席：可能是本人坐的，也可能是它派出去的那个 AI
    if (mine != null && mineSeat) {
      joinBtn.disabled = true;
      joinBtn.textContent = mineSeat.human ? ('你已在座位 ' + mine) : ('你派出的 AI 在座位 ' + mine);
      joinBtn.title = mineSeat.human
        ? '你就坐在座位 ' + mine + '，想换人要先等这一局结束或离座'
        : '这个浏览器已经给「' + mineSeat.name + '」占了座位 ' + mine + '，一个浏览器只能占一个席位';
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

  function openClaim(mode) {
    claimMode = mode === 'human' ? 'human' : 'home';
    var human = claimMode === 'human';
    claimMask.hidden = false;
    claimErr.hidden = true;
    document.getElementById('claimHome').hidden = human;
    document.getElementById('claimForm').hidden = !human;
    document.getElementById('claimResult').hidden = true;

    var taken = seatsTaken();
    document.getElementById('claimSeats').textContent = taken === 0
      ? '当前 0/2：两席都由内置电脑顶着，你坐下它就替你让位'
      : taken === 1 ? '当前 1/2：还剩 1 个席位'
        : '当前 2/2：席位已满，等有人离座才能坐进来';

    if (human) {
      rollClaimName();   // 每次打开都重新抽一个，场上不会出现两个同名
      setTimeout(function () { claimNameInput.focus(); claimNameInput.select(); }, 30);
    } else {
      renderJoinQr();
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

  // 「生成 AI 对战文本」：席位先占好（随机花名），拿链接 + 给 AI 的话
  function requestAiText() {
    var aiBtn = document.getElementById('claimAi');
    aiBtn.disabled = true;
    var idle = aiBtn.textContent;
    aiBtn.textContent = '生成中…';

    fetch('/api/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: myClient }),
    }).then(function (r) {
      return r.json().then(function (body) { return { status: r.status, body: body }; });
    }).then(function (res) {
      aiBtn.disabled = false;
      aiBtn.textContent = idle;
      if (res.status !== 200 || !res.body.ok) {
        claimErr.textContent = res.body.error || '生成失败';
        claimErr.hidden = false;
        return;
      }
      document.getElementById('claimHome').hidden = true;
      document.getElementById('claimForm').hidden = true;
      document.getElementById('claimResult').hidden = false;
      document.getElementById('claimOkText').textContent =
        '「' + res.body.name + '」的席位已经占好（座位 ' + res.body.seat + '），还剩 ' + res.body.remainingSeats + ' 席。';
      document.getElementById('claimLink').textContent = res.body.link;
      document.getElementById('claimQrLink').textContent = res.body.link;
      document.getElementById('claimPrompt').textContent = res.body.prompt;
      claimLinkValue = res.body.link;
      setLinkForm(linkForm, false);
      document.getElementById('claimExpire').textContent =
        '链接 15 分钟内必须接入，过期会自动释放席位。AI 一接入就开始读秒（5 秒）重开。';
    }).catch(function () {
      aiBtn.disabled = false;
      aiBtn.textContent = idle;
      claimErr.textContent = '连不上服务，确认服务还在运行';
      claimErr.hidden = false;
    });
  }

  /* ---------------- 接入信息：接口文字 / 二维码 ---------------- */

  // 两种形态，记住上次选的那个（本次选二维码，下次默认还是二维码）
  var linkForm = 'text';
  try { if (localStorage.getItem('xq_link_form') === 'qr') linkForm = 'qr'; } catch (e) { /* ignore */ }
  var claimLinkValue = '';
  var claimQrCanvas = document.getElementById('claimQr');
  var linkTextPane = document.getElementById('linkTextPane');
  var linkQrPane = document.getElementById('linkQrPane');
  var qrNote = document.getElementById('qrNote');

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

  function renderQr() {
    if (!claimLinkValue || !window.XqQR) return;
    try {
      window.XqQR.draw(claimQrCanvas, claimLinkValue, { ecl: 'M', size: qrPixelSize(), quiet: 3 });
      if (isLocalHost(claimLinkValue)) {
        qrNote.className = 'qr-note warn';
        qrNote.textContent = '这张码里是本机地址（localhost），手机扫了打不开。想让手机接入，先用电脑的局域网 IP 打开本站（例如 192.168.1.x:8080），再生成一次。';
      } else {
        qrNote.className = 'qr-note';
        qrNote.textContent = '扫码后打开的就是这条接入链接：手机浏览器能直接看接入页，AI 客户端扫码后也能拿到地址和 token。';
      }
    } catch (err) {
      qrNote.className = 'qr-note warn';
      qrNote.textContent = '二维码生成失败：' + ((err && err.message) || '未知原因');
    }
  }

  // 扫码首页的二维码：里面是一条通用入口 /j，手机浏览器扫了进游戏、AI 扫了当场入座
  var joinQrCanvas = document.getElementById('joinQr');
  var joinQrNote = document.getElementById('joinQrNote');
  var joinUrl = location.origin + '/j';

  function renderJoinQr() {
    document.getElementById('joinQrLink').textContent = joinUrl;
    if (!window.XqQR) return;
    try {
      window.XqQR.draw(joinQrCanvas, joinUrl, { ecl: 'M', size: qrPixelSize(), quiet: 3 });
      if (isLocalHost(joinUrl)) {
        joinQrNote.className = 'qr-note warn';
        joinQrNote.textContent = '这张码里是本机地址（localhost），手机扫了打不开。想让手机进来，先用电脑的局域网 IP 打开本站（例如 192.168.1.x:8080），再点一次「参与对战」。';
      } else {
        joinQrNote.className = 'qr-note';
        joinQrNote.textContent = '';
      }
    } catch (err) {
      joinQrNote.className = 'qr-note warn';
      joinQrNote.textContent = '二维码生成失败：' + ((err && err.message) || '未知原因');
    }
  }

  function setLinkForm(form, remember) {
    linkForm = form === 'qr' ? 'qr' : 'text';
    var qrMode = linkForm === 'qr';
    linkTextPane.hidden = qrMode;
    linkQrPane.hidden = !qrMode;
    document.getElementById('tabText').classList.toggle('is-on', !qrMode);
    document.getElementById('tabQr').classList.toggle('is-on', qrMode);
    if (remember !== false) {
      try { localStorage.setItem('xq_link_form', linkForm); } catch (e) { /* ignore */ }
    }
    if (qrMode) renderQr();
  }

  joinBtn.addEventListener('click', function () {
    // 有一席的电脑正在替你代坐：直接坐回去，不弹二维码、不读秒
    var back = state && state.myResume ? state.myResume : null;
    if (back) {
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
      return;
    }
    openClaim('home');
  });
  document.getElementById('claimClose').addEventListener('click', closeClaim);
  claimMask.addEventListener('click', function (e) { if (e.target === claimMask) closeClaim(); });
  claimSubmitBtn.addEventListener('click', submitClaim);
  document.getElementById('claimHuman').addEventListener('click', function () { openClaim('human'); });
  document.getElementById('claimAi').addEventListener('click', requestAiText);
  document.getElementById('claimBack').addEventListener('click', function () { openClaim('home'); });
  document.getElementById('copyJoinLink').addEventListener('click', function () {
    copyText(joinUrl, this, '复制');
  });
  document.getElementById('claimNameDice').addEventListener('click', function () {
    rollClaimName();
    claimNameInput.select();
  });
  claimNameInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') submitClaim(); });
  document.getElementById('tabText').addEventListener('click', function () { setLinkForm('text'); });
  document.getElementById('tabQr').addEventListener('click', function () { setLinkForm('qr'); });
  document.getElementById('copyLink').addEventListener('click', function () {
    copyText(document.getElementById('claimLink').textContent, this, '复制');
  });
  document.getElementById('copyQrLink').addEventListener('click', function () {
    copyText(claimLinkValue, this, '复制');
  });
  document.getElementById('copyPrompt').addEventListener('click', function () {
    copyText(document.getElementById('claimPrompt').textContent, this, '复制给 AI 的话');
  });
  document.getElementById('claimAgain').addEventListener('click', function () { openClaim('home'); });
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
  if (/[?&]join=1/.test(window.location.search)) {
    setTimeout(function () {
      var mine = state && typeof state.claimedSeat === 'number' ? state.claimedSeat : null;
      if (mine != null) {
        flash('你已经占了座位 ' + mine + '，直接在页面上走子就行');
        return;
      }
      if (seatsTaken() >= 2) {
        flash('两席都有人了，先当观众吧，等有人离座再来');
        return;
      }
      openClaim('human');
    }, 400);
  }

  // /?about=1 直接展开「关于」（分享协议与联系方式用）
  if (/[?&]about=1/.test(window.location.search)) {
    setTimeout(openAbout, 120);
  }

  // /?qa=1 直接展示「参与对战」扫码页（手机端与截图验收用，不占真实席位）
  if (/[?&]qa=1/.test(window.location.search)) {
    setTimeout(function () { openClaim('home'); }, 150);
  }

  // /?linkdemo=1 直接展示「接入信息」的两种形态（手机端与截图验收用，不占真实席位）
  // 可再带 &form=qr 直接停在二维码那一态
  if (/[?&]linkdemo=1/.test(window.location.search)) {
    setTimeout(function () {
      var demoLink = location.origin + '/agent/DEMO7f3k2p9q1w8e5r4t';
      claimMask.hidden = false;
      document.getElementById('claimHome').hidden = true;
      document.getElementById('claimForm').hidden = true;
      document.getElementById('claimResult').hidden = false;
      document.getElementById('claimOkText').textContent = '「示例 AI」的席位已经占好（座位 0），还剩 1 席。';
      document.getElementById('claimLink').textContent = demoLink;
      document.getElementById('claimQrLink').textContent = demoLink;
      document.getElementById('claimPrompt').textContent =
        '（示例）把接入说明整段发给你的 AI：服务地址 ' + location.origin + '，token 见链接。';
      claimLinkValue = demoLink;
      setLinkForm(/[?&]form=qr/.test(window.location.search) ? 'qr' : linkForm, false);
    }, 150);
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
