/* 模拟交易实验室 v2 · 视图层（参考 core-sim-lab 风格重做）
 * 复用 assets/data.js（行情）与 assets/backtest.js（回测引擎）
 */
(function () {
  var B = window.Backtest, M = window.Market;

  var WIN_LABEL = { '7d': '1 周', '1m': '1 个月', '3m': '3 个月', '6m': '6 个月', '12m': '12 个月' };
  var COLORS = { CORE: '#0a84ff', MERL: '#ff9f0a', STX: '#bf5af2', BABY: '#30d158', MMT: '#ff453a' };
  var CFG = { capital: 10000, fee: 0.001, slip: 0.0005 };

  var S = {
    win: '3m',
    candles: null,
    quotes: {},
    result: null,
    source: null,
    at: 0
  };

  function $(s) { return document.querySelector(s); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function fmtPrice(x) {
    if (!isFinite(x)) return '—';
    var a = Math.abs(x);
    var d = a >= 100 ? 2 : a >= 1 ? 3 : a >= 0.01 ? 5 : 6;
    return x.toFixed(d);
  }
  function fmtPct(x, d) {
    if (x == null || !isFinite(x)) return '—';
    var v = x * 100;
    return (v > 0 ? '+' : '') + v.toFixed(d == null ? 1 : d) + '%';
  }
  function colCls(x) { return x > 0.0001 ? 'return-pos' : x < -0.0001 ? 'return-neg' : 'dim'; }
  function hhmm(ts) {
    var d = new Date(ts);
    var p = function (n) { return String(n).padStart(2, '0'); };
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  /* ---------- 行情条 ---------- */
  function renderTicker() {
    var box = $('#ticker');
    var srcShort = (S.source && S.source.id === 'gate') ? 'Gate 备线' : '欧易现货';
    box.innerHTML = M.SYMBOLS.map(function (s) {
      var q = S.quotes[s.sym] || {};
      var chg = q.chg24;
      return '<div class="ticker-item">' +
        '<div class="pair-name"><i class="pair-dot" style="background:' + (COLORS[s.sym] || '#c7c7cc') + '"></i>' + s.sym + '</div>' +
        '<div class="pair-sub">' + esc(srcShort) + '</div>' +
        '<div class="ticker-price">' + (q.last ? '$' + fmtPrice(q.last) : '—') + '</div>' +
        '<div class="ticker-change ' + (chg > 0 ? 'up' : chg < 0 ? 'down' : 'dim') + '">' +
          (chg == null ? '—' : fmtPct(chg / 100, 2) + ' (24h)') + '</div>' +
      '</div>';
    }).join('');
  }

  /* ---------- 区间切换 ---------- */
  function renderWinTabs() {
    $('#winTabs').innerHTML = B.WINDOWS.map(function (w) {
      return '<button class="seg' + (w.id === S.win ? ' active' : '') + '" data-win="' + w.id + '" role="tab">' +
        WIN_LABEL[w.id] + '</button>';
    }).join('');
  }

  /* ---------- 持币不动 vs 区间回测 ---------- */
  function avgWindow(id) {
    var syms = Object.keys(S.result.symbols);
    var sum = { bh: 0, best: 0, stable: 0 }, beat = 0, n = 0;
    syms.forEach(function (s) {
      var d = S.result.symbols[s];
      var w = d.windows[id];
      if (!w) return;
      sum.bh += w.bh ? w.bh.ret : 0;
      sum.best += w.best ? w.best.ret : 0;
      sum.stable += d.stableWindows[id] ? d.stableWindows[id].ret : 0;
      if (w.best && w.bh && w.best.ret > w.bh.ret) beat++;
      n++;
    });
    n = n || 1;
    return { bh: sum.bh / n, best: sum.best / n, stable: sum.stable / n, beat: beat, n: n };
  }

  function renderCmp() {
    if (!S.result) return;
    var w = S.win;
    var list = S.result.ranking.slice().sort(function (a, b) {
      var sa = a.stableWindows[w], sb = b.stableWindows[w];
      return (sb ? sb.ret : -9) - (sa ? sa.ret : -9);
    });
    var sum = { bh: 0, stable: 0, best: 0, tr: 0 }, n = 0;
    var rows = list.map(function (r) {
      var d = S.result.symbols[r.sym];
      var win = d.windows[w];
      var st = d.stableWindows[w];
      var bh = win && win.bh ? win.bh.ret : 0;
      var best = win && win.best ? win.best.ret : 0;
      var stable = st ? st.ret : 0;
      var tr = st ? st.trades : 0;
      sum.bh += bh; sum.stable += stable; sum.best += best; sum.tr += tr; n++;
      var ex = stable - bh;
      return '<tr data-sym="' + r.sym + '">' +
        '<td><div class="coin-cell"><i class="coin-dot" style="background:' + (COLORS[r.sym] || '#c7c7cc') + '"></i><b>' + r.sym + '</b></div></td>' +
        '<td class="' + colCls(stable) + '"><b>' + fmtPct(stable) + '</b></td>' +
        '<td class="' + colCls(bh) + '">' + fmtPct(bh) + '</td>' +
        '<td class="hide-m dim">' + fmtPct(best) + '</td>' +
        '<td class="' + colCls(ex) + '">' + (ex >= 0 ? '+' : '') + (ex * 100).toFixed(0) + 'pp</td>' +
        '<td class="dim">' + tr + '</td>' +
      '</tr>';
    }).join('');
    n = n || 1;
    var abh = sum.bh / n, ast = sum.stable / n, aex = ast - abh;
    rows += '<tr class="cmp-avg">' +
      '<td><b>五币平均</b></td>' +
      '<td class="' + colCls(ast) + '"><b>' + fmtPct(ast) + '</b></td>' +
      '<td class="' + colCls(abh) + '">' + fmtPct(abh) + '</td>' +
      '<td class="hide-m dim">' + fmtPct(sum.best / n) + '</td>' +
      '<td class="' + colCls(aex) + '">' + (aex >= 0 ? '+' : '') + (aex * 100).toFixed(0) + 'pp</td>' +
      '<td class="dim">' + Math.round(sum.tr / n) + '</td>' +
    '</tr>';
    $('#cmpBody').innerHTML = rows;
  }

  /* ---------- 区间收益表 ---------- */
  function renderResult() {
    var w = S.win;
    var list = S.result.ranking.slice().sort(function (a, b) {
      var sa = a.stableWindows[w], sb = b.stableWindows[w];
      return (sb ? sb.ret : -9) - (sa ? sa.ret : -9);
    });
    $('#tableTitle').textContent = '最近 ' + WIN_LABEL[w].replace(' ', ' ') + ' · 回测结果';
    var first = S.result.symbols[list[0].sym].windows[w];
    $('#dataNote').textContent = first ? ('实际数据 ' + first.coverage + ' 根 4H K 线') : '';

    $('#resultBody').innerHTML = list.map(function (r, i) {
      var d = S.result.symbols[r.sym], st = d.stableWindows[w], bh = d.windows[w].bh;
      var ret = st ? st.ret : 0, base = bh ? bh.ret : 0;
      return '<tr class="clickable" data-sym="' + r.sym + '">' +
        '<td><div class="coin-cell"><i class="coin-dot" style="background:' + COLORS[r.sym] + '"></i><div>' +
          '<span class="coin-name">' + r.sym + '/USDT</span>' +
          '<span class="coin-sub">' + esc(st ? st.name : '—') + '</span></div></div></td>' +
        '<td class="' + colCls(ret) + '">' + fmtPct(ret) + '</td>' +
        '<td class="' + colCls(base) + '">' + fmtPct(base) + '</td>' +
        '<td class="' + colCls(ret - base) + ' hide-m">' + fmtPct(ret - base) + '</td>' +
        '<td class="hide-m dim">' + fmtPct(st ? st.mdd : 0) + '</td>' +
        '<td class="hide-m dim">' + (st ? st.trades : 0) + '</td>' +
        '<td><span class="rank-pill p' + (i + 1) + '">' + (i + 1) + '</span></td>' +
      '</tr>';
    }).join('');
  }

  /* ---------- 五币综合榜 ---------- */
  function renderScore() {
    var wins = B.WINDOWS;
    $('#scoreBody').innerHTML = S.result.ranking.map(function (r, i) {
      var d = S.result.symbols[r.sym];
      var cells = wins.map(function (w) {
        var st = d.stableWindows[w.id];
        var v = st ? st.ret : 0;
        var hide = (w.id === '6m' || w.id === '12m') ? ' class="hide-m ' + colCls(v) + '"' : ' class="' + colCls(v) + '"';
        return '<td' + hide + '>' + fmtPct(v) + '</td>';
      }).join('');
      return '<tr class="clickable" data-sym="' + r.sym + '">' +
        '<td><span class="rank-pill p' + (i + 1) + '">' + (i + 1) + '</span></td>' +
        '<td><div class="coin-cell"><i class="coin-dot" style="background:' + COLORS[r.sym] + '"></i>' +
          '<span class="coin-name">' + r.sym + '/USDT</span></div></td>' +
        cells +
        '<td class="' + colCls(r.composite) + '"><b>' + r.composite.toFixed(1) + '</b></td>' +
      '</tr>';
    }).join('');
  }

  /* ---------- 价格曲线 ---------- */
  function renderChart() {
    var cv = $('#priceChart');
    if (!cv || !S.result || !S.candles) return;
    var dpr = window.devicePixelRatio || 1;
    var w = cv.clientWidth || 640, h = cv.clientHeight || 240;
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
    var ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    var padL = 36, padR = 10, padT = 12, padB = 16;
    var iw = w - padL - padR, ih = h - padT - padB;
    var syms = Object.keys(S.result.symbols);
    var series = [], all = [];

    syms.forEach(function (s) {
      var d = S.result.symbols[s], wd = d.windows[S.win];
      if (!wd || !S.candles[s]) return;
      var part = S.candles[s].slice(wd.i0, wd.i1 + 1);
      if (part.length < 2) return;
      var step = Math.max(1, Math.floor(part.length / 220));
      var base = part[0].c;
      var pts = [];
      for (var i = 0; i < part.length; i += step) pts.push((part[i].c / base) * 100);
      if (pts[pts.length - 1] !== (part[part.length - 1].c / base) * 100) pts.push((part[part.length - 1].c / base) * 100);
      series.push({ sym: s, pts: pts });
      all = all.concat(pts);
    });

    if (!series.length) return;
    var min = Math.min.apply(null, all), max = Math.max.apply(null, all);
    if (max - min < 1) { max += 2; min -= 2; }
    var padY = (max - min) * 0.12;
    min -= padY; max += padY;
    var xOf = function (i, n) { return padL + (n <= 1 ? 0 : (i / (n - 1)) * iw); };
    var yOf = function (v) { return padT + ih - ((v - min) / (max - min)) * ih; };

    ctx.font = '10px -apple-system,BlinkMacSystemFont,sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    [0, 0.5, 1].forEach(function (p) {
      var v = max - (max - min) * p, y = yOf(v);
      ctx.strokeStyle = 'rgba(0,0,0,.06)';
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      ctx.fillStyle = '#a1a1a6';
      ctx.fillText(v.toFixed(0), padL - 6, y);
    });
    if (min < 100 && max > 100) {
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(134,134,139,.5)';
      ctx.beginPath(); ctx.moveTo(padL, yOf(100)); ctx.lineTo(w - padR, yOf(100)); ctx.stroke();
      ctx.restore();
    }
    series.forEach(function (sr) {
      ctx.strokeStyle = COLORS[sr.sym] || '#8e8e93';
      ctx.lineWidth = 1.6;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      sr.pts.forEach(function (v, i) {
        var x = xOf(i, sr.pts.length), y = yOf(v);
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      });
      ctx.stroke();
    });

    $('#chartLegend').innerHTML = syms.map(function (s) {
      var q = S.quotes[s] || {};
      return '<span><i style="background:' + COLORS[s] + '"></i>' + s + (q.last ? ' $' + fmtPrice(q.last) : '') + '</span>';
    }).join('');
  }

  /* ---------- 规则库 ---------- */
  function renderRules() {
    var list = (S.result.ruleRanking && S.result.ruleRanking[S.win]) || [];
    $('#rulesSub').textContent = list.length + ' 条规则在「' + WIN_LABEL[S.win] + '」的表现 · 五币等权平均 · 只做多 · 信号收盘确认、下一根开盘成交';
    $('#ruleList').innerHTML = list.map(function (r, i) {
      return '<div class="rule-row">' +
        '<div class="rule-badge" style="background:' + (i === 0 ? 'linear-gradient(145deg,#ffd60a,#ff9f0a)' : (COLORS.CORE)) + '">' + (i + 1) + '</div>' +
        '<div style="min-width:0">' +
          '<div class="rule-name">' + esc(r.name) + '<span class="rule-tag">' + esc(r.family) + '</span></div>' +
          '<div class="rule-desc">' + esc(r.desc || '') + '</div>' +
        '</div>' +
        '<div class="rule-metrics">' +
          '<div class="rule-ret ' + colCls(r.ret) + '">' + fmtPct(r.ret) + '</div>' +
          '<div class="rule-mdd">回撤 ' + fmtPct(-r.mdd) + ' · ' + r.trades + ' 笔</div>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  /* ---------- 详情浮层 ---------- */
  function openSheet(sym) {
    var d = S.result.symbols[sym];
    if (!d) return;
    var st = d.stableWindows[S.win], bh = d.windows[S.win].bh;
    $('#sheetTitle').innerHTML = '<i class="coin-dot" style="background:' + COLORS[sym] + '"></i>' + sym + '/USDT';
    var wins = B.WINDOWS.map(function (w) {
      var s2 = d.stableWindows[w.id], b2 = d.windows[w.id].bh;
      return '<tr><td>' + WIN_LABEL[w.id] + '</td>' +
        '<td class="' + colCls(s2 ? s2.ret : 0) + '">' + fmtPct(s2 ? s2.ret : 0) + '</td>' +
        '<td class="' + colCls(b2 ? b2.ret : 0) + '">' + fmtPct(b2 ? b2.ret : 0) + '</td></tr>';
    }).join('');
    var trades = (d.bestTrades || []).slice(0, 12).map(function (t) {
      return '<div class="trade-item"><span>' + hhmm(t.t) + '</span>' +
        '<span class="' + (t.side === 'buy' ? 'return-pos' : 'return-neg') + '">' + (t.side === 'buy' ? '买入' : '卖出') + '</span>' +
        '<span>$' + fmtPrice(t.price) + '</span>' +
        '<span class="dim">' + t.qty.toFixed(2) + '</span></div>';
    }).join('');

    $('#sheetBody').innerHTML =
      '<div class="stat-grid">' +
        '<div class="stat-box"><div class="stat-k">最稳规则</div><div class="stat-v" style="font-size:13px">' + esc(d.bestRule ? d.bestRule.name : '—') + '</div></div>' +
        '<div class="stat-box"><div class="stat-k">' + WIN_LABEL[S.win] + '收益</div><div class="stat-v ' + colCls(st ? st.ret : 0) + '">' + fmtPct(st ? st.ret : 0) + '</div></div>' +
        '<div class="stat-box"><div class="stat-k">持币不动</div><div class="stat-v ' + colCls(bh ? bh.ret : 0) + '">' + fmtPct(bh ? bh.ret : 0) + '</div></div>' +
        '<div class="stat-box"><div class="stat-k">最大回撤</div><div class="stat-v dim">' + fmtPct(st ? st.mdd : 0) + '</div></div>' +
        '<div class="stat-box"><div class="stat-k">成交次数</div><div class="stat-v">' + (st ? st.trades : 0) + '</div></div>' +
        '<div class="stat-box"><div class="stat-k">胜率</div><div class="stat-v">' + (st && st.trades ? Math.round(st.winRate * 100) + '%' : '—') + '</div></div>' +
      '</div>' +
      '<div class="card" style="margin-top:0"><div class="card-head"><h3>分区间表现</h3><span class="muted-note">最稳规则 vs 持币不动</span></div>' +
        '<table class="data-table" style="min-width:0"><tbody>' + wins + '</tbody></table></div>' +
      '<div class="card"><div class="card-head"><h3>最近成交</h3><span class="muted-note">最稳规则 · 含滑点</span></div>' +
        (trades ? '<div style="padding:0 20px 14px">' + trades + '</div>' : '<div class="foot-note" style="border-top:0">该规则在最近区间内没有成交。</div>') +
      '</div>';

    $('#sheetMask').classList.add('on');
    $('#sheet').classList.add('on');
  }
  function closeSheet() {
    $('#sheetMask').classList.remove('on');
    $('#sheet').classList.remove('on');
  }

  /* ---------- 状态 ---------- */
  function setBadge(src, at) {
    var badge = $('#sourceBadge');
    badge.classList.add('live');
    var t = at ? new Date(at) : new Date();
    var p = function (n) { return String(n).padStart(2, '0'); };
    $('#sourceText').textContent = (src && src.label ? src.label : '行情') + ' · ' + p(t.getHours()) + ':' + p(t.getMinutes());
    $('#sourceBadge').title = (src && src.label) || '';
  }

  function renderAll() {
    renderTicker();
    renderWinTabs();
    renderCmp();
    renderResult();
    renderScore();
    renderChart();
    renderRules();
  }

  /* ---------- 加载 ---------- */
  function load() {
    var bar = $('#statusBar');
    bar.hidden = false;
    $('#statusText').textContent = '正在连接行情…';
    $('#statusFill').style.width = '0%';
    $('#refreshBtn').classList.add('spin');

    return M.loadAll({
      prefSource: 'auto',
      months: 12,
      onStatus: function (m) { $('#statusText').textContent = m; },
      onProgress: function (done, total) { $('#statusFill').style.width = Math.round(done / total * 100) + '%'; }
    }).then(function (res) {
      S.candles = res.candles || {};
      S.quotes = res.quotes || {};
      S.source = res.source || null;
      S.at = res.at || Date.now();
      S.result = B.analyze(S.candles, CFG);
      setBadge(S.source, S.at);
      var t = new Date(S.at);
      $('#dataStamp').textContent = t.toLocaleString('zh-CN', { hour12: false });
      bar.hidden = true;
      $('#refreshBtn').classList.remove('spin');
      renderAll();
    }).catch(function (e) {
      $('#statusText').textContent = '加载失败：' + (e && e.message ? e.message : e) + '（点右上角刷新重试）';
      $('#refreshBtn').classList.remove('spin');
    });
  }

  /* ---------- 事件 ---------- */
  document.addEventListener('click', function (ev) {
    var t = ev.target.closest('[data-win],[data-sym],#refreshBtn,#sheetClose,#sheetMask');
    if (!t) return;
    if (t.id === 'refreshBtn') { load(); return; }
    if (t.id === 'sheetClose' || t.id === 'sheetMask') { closeSheet(); return; }
    if (t.dataset.win) {
      S.win = t.dataset.win;
      renderWinTabs(); renderCmp(); renderResult(); renderScore(); renderChart(); renderRules();
      return;
    }
    if (t.dataset.sym) { openSheet(t.dataset.sym); }
  });

  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeSheet(); });
  var rt;
  window.addEventListener('resize', function () {
    clearTimeout(rt);
    rt = setTimeout(function () { if (S.result) renderChart(); }, 150);
  });

  load();
})();
