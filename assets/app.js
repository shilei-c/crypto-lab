/* ===========================================================
   app.js — 界面与交互
   =========================================================== */
(function () {
  'use strict';

  var M = window.Market, B = window.Backtest;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var WIN_LABEL = { '7d': '近 7 日', '1m': '近 1 月', '3m': '近 3 月', '6m': '近 6 月', '12m': '近 12 月' };
  var WIN_IDS = ['7d', '1m', '3m', '6m', '12m'];

  /* ---------------- 状态 ---------------- */
  var S = {
    settings: {
      capital: 10000,
      fee: 0.001,
      slip: 0.0005,
      source: 'auto',
      proxy: '',
      refreshSec: 30,
      candleRefreshMin: 15,
      dailyCap: 20000
    },
    candles: {},
    quotes: {},
    result: null,
    sourceId: '',
    sourceLabel: '',
    view: 'rank',
    windowId: '3m',
    lastSync: 0,
    loading: false,
    progress: { done: 0, total: 5 },
    nextTick: 0,
    timer: null,
    candleTimer: null
  };

  /* ---------------- 工具 ---------------- */
  function loadSettings() {
    try {
      var o = JSON.parse(localStorage.getItem('mkt:settings') || 'null');
      if (o) Object.keys(o).forEach(function (k) { if (o[k] !== undefined && o[k] !== null) S.settings[k] = o[k]; });
    } catch (e) {}
  }
  function saveSettings() {
    try { localStorage.setItem('mkt:settings', JSON.stringify(S.settings)); } catch (e) {}
  }

  function fmtPrice(p) {
    if (!isFinite(p)) return '—';
    var d = p >= 100 ? 2 : p >= 1 ? 4 : p >= 0.1 ? 5 : p >= 0.01 ? 6 : 7;
    return p.toFixed(d);
  }
  function fmtPct(x, d) {
    if (!isFinite(x)) return '—';
    var v = x * 100;
    return (v > 0 ? '+' : '') + v.toFixed(d == null ? 1 : d) + '%';
  }
  function pctClass(x) { return x > 0 ? 'up-c' : (x < 0 ? 'down-c' : 'dim'); }
  function winTxt(x) { return x && x.trades ? Math.round(x.winRate * 100) + '%' : '—'; }
  function fmtTime(ts) {
    if (!ts) return '—';
    var d = new Date(ts), n = new Date();
    var hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    if (d.toDateString() === n.toDateString()) return '今天 ' + hm;
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hm;
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }

  var toastTimer;
  function toast(msg) {
    var el = $('#toast');
    el.textContent = msg;
    el.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('on'); }, 2200);
  }

  /* ---------------- 顶部状态 ---------------- */
  function paintStatus(text, level) {
    var dot = $('#statusDot');
    dot.className = 'dot ' + (level || '');
    $('#statusText').innerHTML = text;
  }

  function updateStatus() {
    var st = M.stats();
    var q = S.quotes;
    var parts = [];
    parts.push(esc(S.sourceLabel || '行情连接中'));
    if (S.lastSync) parts.push(fmtTime(S.lastSync) + ' 更新');
    parts.push('今日 ' + st.count + ' 次请求');
    if (st.errors) parts.push('失败 ' + st.errors);
    paintStatus(parts.join('<span class="sep" style="opacity:.4;margin:0 6px">·</span>'),
      S.loading ? 'warn' : (S.candles && Object.keys(S.candles).length ? 'live' : ''));
  }

  /* ---------------- 数据加载 ---------------- */
  function bootFromCache() {
    var got = 0, c = {};
    M.SYMBOLS.forEach(function (s) {
      var r = M.readCache(s.sym);
      if (r && r.rows.length > 200) { c[s.sym] = r.rows; got++; }
    });
    if (got >= 3) {
      S.candles = c;
      S.sourceLabel = '本地缓存（后台更新中）';
      runAnalysis();
      return true;
    }
    return false;
  }

  function runAnalysis() {
    try {
      S.result = B.analyze(S.candles, {
        capital: S.settings.capital,
        fee: S.settings.fee,
        slip: S.settings.slip
      });
      render();
    } catch (e) {
      console.error('[backtest]', (e && e.stack) || e);
      toast('回测计算失败：' + e.message);
    }
  }

  function syncData(opts) {
    opts = opts || {};
    if (S.loading) return Promise.resolve();
    S.loading = true;
    S.progress = { done: 0, total: M.SYMBOLS.length };
    if (!S.result) renderLoading();
    updateStatus();

    return M.loadAll({
      prefSource: S.settings.source,
      proxy: S.settings.proxy,
      months: 12,
      onStatus: function (msg) {
        paintStatus(esc(msg), 'warn');
      },
      onProgress: function (d, t) {
        S.progress = { done: d, total: t };
        var bar = $('#progBar');
        if (bar) bar.style.width = (d / t * 100) + '%';
      }
    }).then(function (res) {
      S.sourceId = res.source.id;
      S.sourceLabel = res.source.label;
      if (res.candles && Object.keys(res.candles).length) {
        S.candles = res.candles;
      }
      if (res.quotes && Object.keys(res.quotes).length) S.quotes = res.quotes;
      S.lastSync = res.at || Date.now();
      S.loading = false;
      if (res.errors && res.errors.length) {
        console.warn('采集警告', res.errors);
        toast(res.errors.length + ' 个币种采集失败，已用缓存兜底');
      }
      runAnalysis();
      updateStatus();
    }).catch(function (e) {
      S.loading = false;
      console.error(e);
      paintStatus('行情连接失败，正在使用缓存', 'err');
      if (!S.result) renderError(e.message);
    });
  }

  function refreshQuotes() {
    if (S.loading) return;
    var st = M.stats();
    if (st.count > S.settings.dailyCap) {
      paintStatus('已达今日免费请求上限，明日自动恢复', 'warn');
      return;
    }
    var base = S.sourceId === 'okx' ? 'https://www.okx.com'
      : S.sourceId === 'proxy' ? (S.settings.proxy || '').replace(/\/+$/, '')
      : S.sourceId === 'edge' ? ''
      : 'https://api.gateio.ws';
    if (!S.sourceId) return;
    M.fetchQuotes(S.sourceId, base).then(function (q) {
      if (q && Object.keys(q).length) {
        S.quotes = q;
        S.lastSync = Date.now();
        renderPriceBits();
        updateStatus();
      }
    });
  }

  /* ---------------- 渲染入口 ---------------- */
  function render() {
    if (!S.result) { renderLoading(); return; }
    var view = S.view;
    if (view === 'rank') renderRank();
    else if (view === 'window') renderWindow();
    else if (view === 'rules') renderRules();
    else renderSettings();
    updateStatus();
    if (S.pendingDetail) {
      var pd = S.pendingDetail;
      S.pendingDetail = null;
      setTimeout(function () { openDetail(pd); }, 60);
    }
  }

  function renderLoading() {
    $('#view').innerHTML =
      '<section class="skeleton-wrap"><div class="skel-card"></div><div class="skel-card"></div><div class="skel-card"></div></section>' +
      '<div class="progress"><span>首次采集 12 个月 1H K 线</span><div class="track"><i id="progBar" style="width:0"></i></div><span class="num">' +
      S.progress.done + '/' + S.progress.total + '</span></div>';
  }

  function renderError(msg) {
    $('#view').innerHTML = '<div class="empty"><div class="big">⚠️</div>行情拉取失败<br><span class="dim" style="font-size:12px">' +
      esc(msg || '') + '</span><div style="margin-top:18px"><button class="btn primary" data-act="retry">重新连接</button></div></div>';
  }

  /* ---------------- 图表 ---------------- */
  function lineChart(vals, opts) {
    opts = opts || {};
    var w = 600, h = opts.height || 170, pad = 6;
    if (!vals || vals.length < 2) return '<div class="empty" style="padding:26px 0">数据不足</div>';
    var min = Math.min.apply(null, vals), max = Math.max.apply(null, vals);
    if (max === min) { max = min + 1; }
    var rng = max - min;
    var X = function (i) { return pad + (w - pad * 2) * (i / (vals.length - 1)); };
    var Y = function (v) { return h - pad - (h - pad * 2) * ((v - min) / rng); };
    var pts = vals.map(function (v, i) { return X(i).toFixed(1) + ',' + Y(v).toFixed(1); });
    var d = 'M' + pts.join('L');
    var area = d + 'L' + X(vals.length - 1).toFixed(1) + ',' + (h - pad) + 'L' + X(0).toFixed(1) + ',' + (h - pad) + 'Z';
    var up = vals[vals.length - 1] >= vals[0];
    var color = up ? 'var(--up)' : 'var(--down)';
    var gid = 'g' + Math.random().toString(36).slice(2, 7);
    var baseLine = opts.base != null && opts.base >= min && opts.base <= max
      ? '<line x1="' + pad + '" x2="' + (w - pad) + '" y1="' + Y(opts.base).toFixed(1) + '" y2="' + Y(opts.base).toFixed(1) +
        '" stroke="var(--hair-strong)" stroke-width="1" stroke-dasharray="4 5" />' : '';
    return '<svg viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" style="height:' + h + 'px" role="img">' +
      '<defs><linearGradient id="' + gid + '" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="' + color + '" stop-opacity=".22"/>' +
      '<stop offset="100%" stop-color="' + color + '" stop-opacity="0"/></linearGradient></defs>' +
      baseLine +
      '<path d="' + area + '" fill="url(#' + gid + ')"/>' +
      '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>' +
      '</svg>';
  }

  function windowBars(win) {
    var vals = WIN_IDS.map(function (k) { return win[k] ? win[k].ret : 0; });
    var maxAbs = Math.max.apply(null, vals.map(function (v) { return Math.abs(v); }).concat([0.01]));
    return '<div class="bars">' + vals.map(function (v) {
      var hgt = Math.max(3, Math.round(22 * Math.abs(v) / maxAbs));
      return '<i class="' + (v >= 0 ? 'p' : 'n') + '" style="height:' + hgt + 'px"></i>';
    }).join('') + '</div>';
  }

  /* ---------------- 视图：总榜 ---------------- */
  function renderRank() {
    var R = S.result.ranking;
    var html = '';
    html += '<div class="segmented" data-seg="win">' + WIN_IDS.map(function (id) {
      return '<button class="' + (S.windowId === id ? 'on' : '') + '" data-act="win" data-win="' + id + '">' + WIN_LABEL[id] + '</button>';
    }).join('') + '</div>';

    // 区间概览
    var w = S.windowId;
    var bestRow = null, sumRet = 0, bhSum = 0, cnt = 0;
    R.forEach(function (r) {
      var st = S.result.symbols[r.sym].stableWindows[w];
      var bh = S.result.symbols[r.sym].windows[w].bh;
      if (st) { sumRet += st.ret; cnt++; }
      if (bh) bhSum += bh.ret;
      var dw = S.result.symbols[r.sym].windows[w].best;
      if (dw && (!bestRow || dw.ret > bestRow.ret)) bestRow = { sym: r.sym, ret: dw.ret, name: dw.name };
    });

    html += '<div class="card">' +
      '<div style="display:flex;justify-content:space-between;align-items:flex-start">' +
        '<div><div class="dim" style="font-size:12px">' + WIN_LABEL[w] + ' · 5 币平均（最稳规则）</div>' +
        '<div class="num ' + pctClass(sumRet / (cnt || 1)) + '" style="font-size:34px;font-weight:660;letter-spacing:-.03em;margin-top:2px">' +
        fmtPct(sumRet / (cnt || 1)) + '</div></div>' +
        '<div style="text-align:right"><div class="dim" style="font-size:12px">区间最佳</div>' +
        '<div class="num up-c" style="font-size:19px;font-weight:640;margin-top:4px">' + (bestRow ? fmtPct(bestRow.ret) : '—') + '</div>' +
        '<div class="dim" style="font-size:11px">' + (bestRow ? esc(bestRow.sym + ' · ' + bestRow.name) : '') + '</div></div>' +
      '</div>' +
      '<div class="kv-row" style="border-top:.5px solid var(--hair);padding-top:11px;margin-top:13px">' +
        '<div class="kv"><b class="' + pctClass(bhSum / (cnt || 1)) + '">' + fmtPct(bhSum / (cnt || 1)) + '</b><span>买入持有基准</span></div>' +
        '<div class="kv"><b>' + (R.length ? R[0].sym : '—') + '</b><span>当前榜首</span></div>' +
        '<div class="kv"><b class="num">' + (cnt ? Math.round(100 * R.filter(function (r) {
          var st = S.result.symbols[r.sym].stableWindows[w]; return st && st.ret > 0; }).length / cnt) : 0) + '%</b><span>跑赢零轴占比</span></div>' +
      '</div>' +
    '</div>';
    html += '<div class="section-title"><h2>综合排名</h2><span class="hint">7日 10% · 1月 15% · 3/6/12月各 25%</span></div>';
    html += '<div class="rank-list">';
    R.forEach(function (r) {
      var symData = S.result.symbols[r.sym];
      var q = S.quotes[r.sym];
      var price = q ? q.last : symData.lastClose;
      var chg = q ? q.chg24 : null;
      var stRow = symData.stableWindows[w];
      var topCls = r.rank === 1 ? 'top1' : r.rank === 2 ? 'top2' : r.rank === 3 ? 'top3' : '';
      html += '<div class="rank-card" data-act="detail" data-sym="' + r.sym + '">' +
        '<div class="rank-no ' + topCls + '">' + r.rank + '</div>' +
        '<div class="rank-main">' +
          '<div class="rank-head"><span class="sym">' + r.sym + '</span>' +
            (chg == null ? '' : '<span class="chip ' + (chg >= 0 ? 'up' : 'down') + ' num" data-price="' + r.sym + '">' + (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%</span>') +
          '</div>' +
          '<div class="rank-sub"><span data-price-txt="' + r.sym + '">' + fmtPrice(price) + '</span>' +
            '<span class="dim">·</span><span>' + esc(r.stableRule ? r.stableRule.name : '—') + '</span></div>' +
        '</div>' +
        '<div class="rank-right">' +
          '<div class="rank-cost num ' + pctClass(stRow ? stRow.ret : 0) + '">' + (stRow ? fmtPct(stRow.ret) : '—') + '</div>' +
          windowBars(r.stableWindows) +
        '</div>' +
      '</div>';
    });
    html += '</div>';
    html += '<div class="section-title"><h2>' + WIN_LABEL[w] + '规则明细</h2><span class="hint">该区间事后最优规则</span></div>';
    html += '<div class="table-card">' +
      '<div class="trow head"><span>币种</span><span>区间最佳规则</span><span class="r">收益</span><span class="r">回撤</span><span class="r col-vol">胜率</span></div>' +
      R.map(function (r) {
        var b = S.result.symbols[r.sym].windows[w].best;
        return '<div class="trow clickable" data-act="detail" data-sym="' + r.sym + '">' +
          '<span><b>' + r.sym + '</b></span>' +
          '<span class="rule-name">' + esc(b.name) + '</span>' +
          '<span class="r num ' + pctClass(b.ret) + '">' + fmtPct(b.ret) + '</span>' +
          '<span class="r num dim">' + fmtPct(b.mdd) + '</span>' +
          '<span class="r num dim col-vol">' + winTxt(b) + '</span>' +
        '</div>';
      }).join('') +
    '</div>';

    html += '<p class="dim" style="font-size:11.5px;line-height:1.6;margin:16px 4px 0">' +
      '综合排名使用「跨周期最稳规则」计算：同一套参数贯穿 7 日到 12 月，避免每个区间事后挑最优。' +
      '所有结果均为模拟回测，含 ' + (S.settings.fee * 100).toFixed(2) + '% 手续费与滑点，不构成投资建议。</p>';
    $('#view').innerHTML = html;
  }

  /* ---------------- 视图：区间回测 ---------------- */
  function renderWindow() {
    var R = S.result.ranking, w = S.windowId;
    var html = '<div class="segmented">' + WIN_IDS.map(function (id) {
      return '<button class="' + (w === id ? 'on' : '') + '" data-act="win" data-win="' + id + '">' + WIN_LABEL[id] + '</button>';
    }).join('') + '</div>';

    // 跨区间对比：持币不动 vs 区间回测
    var cmp = WIN_IDS.map(function (id) {
      var bhSum = 0, bestSum = 0, stableSum = 0, beat = 0, cnt = 0, bestName = '';
      R.forEach(function (r) {
        var d = S.result.symbols[r.sym].windows[id];
        var st = S.result.symbols[r.sym].stableWindows[id];
        if (!d) return;
        bhSum += d.bh ? d.bh.ret : 0;
        bestSum += d.best ? d.best.ret : 0;
        if (st) stableSum += st.ret;
        if (d.best && d.bh && d.best.ret > d.bh.ret) beat++;
        cnt++;
      });
      return { id: id, label: WIN_LABEL[id], bh: bhSum / cnt, best: bestSum / cnt, stable: stableSum / cnt, beat: beat, cnt: cnt };
    });

    html += '<div class="section-title"><h2>持币不动 vs 区间回测</h2><span class="hint">5 币等权平均</span></div>';
    html += '<div class="table-card">' +
      '<div class="trow head" style="grid-template-columns:1fr .9fr .9fr .9fr .75fr">' +
        '<span>区间</span><span class="r">持币不动</span><span class="r">最优规则</span><span class="r">最稳规则</span><span class="r">领先</span></div>' +
      cmp.map(function (x) {
        var lead = x.best - x.bh;
        var on = x.id === w;
        return '<div class="trow clickable" data-act="win" data-win="' + x.id + '"' +
          ' style="grid-template-columns:1fr .9fr .9fr .9fr .75fr' + (on ? ';background:var(--fill-2);border-radius:12px' : '') + '">' +
          '<span><b>' + x.label + '</b>' + (on ? ' <span class="dim" style="font-size:11px">当前</span>' : '') + '</span>' +
          '<span class="r num ' + pctClass(x.bh) + '">' + fmtPct(x.bh) + '</span>' +
          '<span class="r num dim">' + fmtPct(x.best) + '</span>' +
          '<span class="r num ' + pctClass(x.stable) + '"><b>' + fmtPct(x.stable) + '</b></span>' +
          '<span class="r num ' + pctClass(lead) + '">' + (lead > 0 ? '+' : '') + (lead * 100).toFixed(0) + 'pp</span>' +
        '</div>';
      }).join('') +
    '</div>';
    html += '<div class="card tight" style="margin-top:8px"><div class="dim" style="font-size:12px;line-height:1.65">' +
      '「持币不动」= 区间首根开盘全仓买入、持有到期末；「最优规则」= 该区间 20 条规则里收益最高的那条，事后视角，只当上限；「最稳规则」= 参数贯穿 5 个区间都靠前的那条，可实盘复现，看它才作数。' +
      '三列都含 0.1% 手续费 + 0.05% 滑点，取 5 币等权平均；点任意一行可切到该区间。</div></div>';

    // 排名（按该区间最稳规则收益）
    var sorted = R.slice().sort(function (a, b) {
      var sa = S.result.symbols[a.sym].stableWindows[w], sb = S.result.symbols[b.sym].stableWindows[w];
      return (sb ? sb.ret : -9) - (sa ? sa.ret : -9);
    });

    html += '<div class="table-card">' +
      '<div class="trow head"><span>排名 / 币种</span><span>最稳规则</span><span class="r">收益</span><span class="r">回撤</span><span class="r col-vol">交易</span></div>' +
      sorted.map(function (r, i) {
        var st = S.result.symbols[r.sym].stableWindows[w];
        if (!st) return '';
        return '<div class="trow clickable" data-act="detail" data-sym="' + r.sym + '">' +
          '<span><b style="display:inline-block;min-width:20px;color:var(--text-3)">' + (i + 1) + '</b> <b>' + r.sym + '</b></span>' +
          '<span class="rule-name">' + esc(st.name) + '</span>' +
          '<span class="r num ' + pctClass(st.ret) + '"><b>' + fmtPct(st.ret) + '</b></span>' +
          '<span class="r num dim">' + fmtPct(st.mdd) + '</span>' +
          '<span class="r num dim col-vol">' + st.trades + '</span>' +
        '</div>';
      }).join('') +
    '</div>';

    // 分布卡
    html += '<div class="section-title"><h2>' + WIN_LABEL[w] + '结构</h2><span class="hint">对比基准与离散度</span></div>';
    html += '<div class="card">';
    var rows = sorted.map(function (r) {
      var st = S.result.symbols[r.sym].stableWindows[w];
      var bh = S.result.symbols[r.sym].windows[w].bh;
      return { sym: r.sym, stable: st, bh: bh, name: st ? st.name : '' };
    });
    html += '<div class="trow head" style="padding-left:0;padding-right:0;background:transparent;grid-template-columns:1fr 1.4fr .85fr .85fr">' +
      '<span>币种</span><span>规则</span><span class="r">最稳</span><span class="r">持有</span></div>';
    rows.forEach(function (x) {
      if (!x.stable) return;
      html += '<div class="trow" style="padding-left:0;padding-right:0;grid-template-columns:1fr 1.4fr .85fr .85fr">' +
        '<span><b>' + x.sym + '</b></span>' +
        '<span class="rule-name">' + esc(x.name) + '</span>' +
        '<span class="r num ' + pctClass(x.stable.ret) + '">' + fmtPct(x.stable.ret) + '</span>' +
        '<span class="r num ' + pctClass(x.bh ? x.bh.ret : 0) + '">' + fmtPct(x.bh ? x.bh.ret : 0) + '</span>' +
      '</div>';
    });
    html += '</div>';

    html += '<div class="section-title"><h2>区间最佳（事后最优）</h2><span class="hint">仅作上限参考</span></div>';
    html += '<div class="table-card">' +
      '<div class="trow head"><span>币种</span><span>最优规则</span><span class="r">收益</span><span class="r">回撤</span><span class="r col-vol">胜率</span></div>' +
      R.map(function (r) { return { sym: r.sym, b: S.result.symbols[r.sym].windows[w].best }; })
        .sort(function (a, b) { return b.b.ret - a.b.ret; })
        .map(function (x) {
        var b = x.b;
        return '<div class="trow"><span><b>' + x.sym + '</b></span>' +
          '<span class="rule-name">' + esc(b.name) + '</span>' +
          '<span class="r num ' + pctClass(b.ret) + '">' + fmtPct(b.ret) + '</span>' +
          '<span class="r num dim">' + fmtPct(b.mdd) + '</span>' +
          '<span class="r num dim col-vol">' + winTxt(b) + '</span></div>';
      }).join('') + '</div>';

    $('#view').innerHTML = html;
  }

  /* ---------------- 视图：规则库 ---------------- */
  function renderRules() {
    var w = S.windowId;
    var list = S.result.ruleRanking[w] || [];
    var html = '<div class="segmented">' + WIN_IDS.map(function (id) {
      return '<button class="' + (w === id ? 'on' : '') + '" data-act="win" data-win="' + id + '">' + WIN_LABEL[id] + '</button>';
    }).join('') + '</div>';

    html += '<div class="card tight" style="margin-bottom:12px">' +
      '<div style="font-size:13px;color:var(--text-2);line-height:1.6">' +
      '共 <b>' + B.RULES.length + '</b> 条规则、5 个币种、' + WIN_LABEL[w] + ' 区间横评。收益为 5 币等权平均，含手续费与滑点。</div></div>';

    html += '<div class="rule-list">' +
      list.map(function (r, i) {
        return '<div class="rule-item" data-act="rule" data-rule="' + r.id + '">' +
          '<div class="ri-top"><span class="ri-rank">' + (i + 1) + '</span>' +
            '<span class="ri-name">' + esc(r.name) + '</span>' +
            '<span class="chip">' + esc(r.family) + '</span>' +
            '<span class="ri-ret num ' + pctClass(r.ret) + '">' + fmtPct(r.ret) + '</span></div>' +
          '<div class="ri-sub"><span>回撤 ' + fmtPct(-r.mdd) + '</span>' +
            '<span>胜率 ' + (r.trades ? Math.round(r.winRate * 100) + '%' : '—') + '</span>' +
            '<span>交易 ' + r.trades + ' 次</span></div>' +
        '</div>';
      }).join('') + '</div>';

    html += '<p class="dim" style="font-size:11.5px;line-height:1.6;margin:16px 4px 0">' +
      '点任意规则可查看它在 5 个币种上的逐币表现与规则说明。</p>';

    $('#view').innerHTML = html;
  }

  /* ---------------- 视图：设置 ---------------- */
  function renderSettings() {
    var st = M.stats();
    var ci = M.cacheInfo();
    var s = S.settings;
    var html = '<div class="section-title" style="margin-top:4px"><h2>回测参数</h2></div>';
    html += '<div class="card">' +
      field('初始本金', '<input type="number" inputmode="decimal" data-set="capital" value="' + s.capital + '" step="1000">', 'USDT，模拟账户初始资金') +
      field('手续费', '<input type="number" inputmode="decimal" data-set="fee" value="' + (s.fee * 100).toFixed(3) + '" step="0.01">', '单边百分比，默认 0.1%') +
      field('滑点', '<input type="number" inputmode="decimal" data-set="slip" value="' + (s.slip * 100).toFixed(3) + '" step="0.01">', '单边百分比，默认 0.05%') +
    '</div>';

    html += '<div class="section-title"><h2>行情采集</h2></div>';
    html += '<div class="card">' +
      field('数据源', '<select data-set="source" style="width:150px;padding:8px 11px;border-radius:10px;background:var(--fill-2);border:.5px solid transparent;text-align:right">' +
        ['auto', 'edge', 'okx', 'proxy', 'gate'].map(function (k) {
          var label = { auto: '自动优选', edge: '云端采集', okx: '欧易直连', proxy: '欧易代理', gate: 'Gate 备线' }[k];
          return '<option value="' + k + '"' + (s.source === k ? ' selected' : '') + '>' + label + '</option>';
        }).join('') + '</select>', '自动：云端采集优先，其次欧易直连，最后备线') +
      field('代理地址', '<input type="text" data-set="proxy" value="' + esc(s.proxy) + '" placeholder="https://xxx.workers.dev">', '自建欧易代理，可全程走欧易') +
      field('快照刷新', '<input type="number" data-set="refreshSec" value="' + s.refreshSec + '" step="5">', '秒，价格快照刷新间隔') +
      field('K线刷新', '<input type="number" data-set="candleRefreshMin" value="' + s.candleRefreshMin + '" step="1">', '分钟，补齐最新 K 线并重算') +
      field('每日上限', '<input type="number" data-set="dailyCap" value="' + s.dailyCap + '" step="500">', '次，免费额度保护阈值') +
    '</div>';

    html += '<div class="section-title"><h2>采集状态</h2></div>';
    html += '<div class="card">' +
      '<div class="kv-row" style="margin:0">' +
        '<div class="kv"><b class="num">' + st.count + '</b><span>今日请求</span></div>' +
        '<div class="kv"><b class="num">' + ci.rows + '</b><span>缓存K线</span></div>' +
        '<div class="kv"><b class="num">' + ci.kb + 'KB</b><span>缓存体积</span></div>' +
      '</div>' +
      '<div class="dim" style="font-size:11.5px;line-height:1.6;margin-top:12px;padding-top:11px;border-top:.5px solid var(--hair)">' +
        '当前源：' + esc(S.sourceLabel || '未连接') + '<br>' +
        'K 线区间：' + (S.candles && S.candles.CORE ? fmtTime(S.candles.CORE[0].t) + ' → ' + fmtTime(S.candles.CORE[S.candles.CORE.length - 1].t) : '—') + '<br>' +
        '缓存更新时间：' + (ci.updated ? fmtTime(ci.updated) : '—') +
      '</div>' +
    '</div>';

    html += '<div class="btn-row"><button class="btn primary block" data-act="resync">立即重新采集</button>' +
      '<button class="btn danger block" data-act="clear">清空缓存</button></div>';

    html += '<div class="section-title"><h2>关于</h2></div>';
    html += '<div class="card"><div class="dim" style="font-size:12.5px;line-height:1.7">' +
      '本页为纯前端模拟交易实验室：行情直连交易所公共接口，回测在浏览器本地完成，无需服务器、不上传任何数据。<br><br>' +
      '价格源自欧易 OKX 公共行情；当网络无法访问欧易时自动切换 Gate 备线（同币对价格联动，差异通常在万分之几）。' +
      '若需全程欧易数据，部署一个免费 Cloudflare Worker 代理并在上方填入地址即可。<br><br>' +
      '所有收益均为历史回测的模拟结果，不代表未来表现。</div></div>';

    html += '<p class="dim" style="text-align:center;font-size:11px;margin:22px 0 6px">模拟交易实验室 · v1.0</p>';

    $('#view').innerHTML = html;
    bindSettings();
  }

  function field(label, control, desc) {
    return '<div class="field"><div><div class="label">' + label + '</div>' +
      (desc ? '<div class="desc">' + desc + '</div>' : '') + '</div>' + control + '</div>';
  }

  function bindSettings() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-set]'), function (el) {
      el.addEventListener('change', function () {
        var k = el.getAttribute('data-set');
        var v = el.value;
        if (k === 'fee' || k === 'slip') v = parseFloat(v) / 100;
        else if (['capital', 'refreshSec', 'candleRefreshMin', 'dailyCap'].indexOf(k) >= 0) v = Math.max(1, parseFloat(v) || 1);
        S.settings[k] = v;
        saveSettings();
        if (k === 'capital' || k === 'fee' || k === 'slip') { runAnalysis(); toast('参数已更新，回测已重算'); }
        if (k === 'source' || k === 'proxy') { toast('正在按新数据源重新采集…'); syncData(); setupTimers(); }
        if (k === 'refreshSec' || k === 'candleRefreshMin') setupTimers();
        if (k === 'dailyCap') updateStatus();
      });
    });
  }

  /* ---------------- 详情浮层 ---------------- */
  function openDetail(sym) {
    var d = S.result.symbols[sym];
    if (!d) return;
    var r = S.result.ranking.filter(function (x) { return x.sym === sym; })[0] || {};
    var q = S.quotes[sym];
    var price = q ? q.last : d.lastClose;
    var chg = q ? q.chg24 : null;
    var name = (M.SYMBOLS.filter(function (s) { return s.sym === sym; })[0] || {}).name || '';

    var html = '<div class="sheet-grip"></div>' +
      '<div class="sheet-head"><div><h3>' + sym + '</h3>' +
      '<div class="dim" style="font-size:12.5px;margin-top:2px">' + esc(name) + ' · 综合排名 #' + (r.rank || '-') + '</div></div>' +
      '<button class="sheet-close" data-act="close">完成</button></div>';

    html += '<div style="display:flex;align-items:baseline;gap:10px;margin-top:10px">' +
      '<div class="num" style="font-size:30px;font-weight:660;letter-spacing:-.03em">' + fmtPrice(price) + '</div>' +
      (chg == null ? '' : '<span class="chip ' + (chg >= 0 ? 'up' : 'down') + ' num">' + (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%</span>') +
      '<span class="dim" style="font-size:12px">24h</span></div>';

    html += '<div class="chart-box">' + lineChart(d.curve, { base: S.settings.capital, height: 150 }) + '</div>' +
      '<div class="chart-legend"><span>' + fmtTime(d.firstT) + '</span><span>' +
      esc(d.bestRule ? d.bestRule.name : '') + ' 权益曲线</span><span>' + fmtTime(d.lastT) + '</span></div>';

    var w12 = d.stableWindows['12m'];
    html += '<div class="detail-stats">' +
      dstat(w12 ? fmtPct(w12.ret) : '—', '12月收益', w12 ? pctClass(w12.ret) : '') +
      dstat(w12 ? fmtPct(w12.mdd) : '—', '最大回撤', '') +
      dstat(w12 ? winTxt(w12) : '—', '胜率', '') +
    '</div>';

    html += '<div class="section-title"><h2>分区间表现</h2><span class="hint">同一规则贯穿</span></div>';
    html += '<div class="table-card">' +
      '<div class="trow head"><span>区间</span><span>收益 / 回撤</span><span class="r">交易</span><span class="r">胜率</span></div>' +
      WIN_IDS.map(function (id) {
        var st = d.stableWindows[id];
        if (!st) return '';
        return '<div class="trow"><span>' + WIN_LABEL[id] + '</span>' +
          '<span class="num"><b class="' + pctClass(st.ret) + '">' + fmtPct(st.ret) + '</b> <span class="dim">/ ' + fmtPct(st.mdd) + '</span></span>' +
          '<span class="r num dim">' + st.trades + '</span>' +
          '<span class="r num dim">' + winTxt(st) + '</span></div>';
      }).join('') + '</div>';

    html += '<div class="section-title"><h2>规则横评（' + WIN_LABEL[S.windowId] + '）</h2><span class="hint">按表现排序</span></div>';
    html += '<div class="table-card">' +
      d.windows[S.windowId].rows.slice(0, 8).map(function (x) {
        var on = x.id === d.stableId;
        return '<div class="trow" style="grid-template-columns:1.6fr .8fr .7fr .6fr">' +
          '<span class="rule-name"' + (on ? ' style="color:var(--accent);font-weight:600"' : '') + '>' + esc(x.name) + (on ? ' ·' : '') + '</span>' +
          '<span class="r num ' + pctClass(x.ret) + '">' + fmtPct(x.ret) + '</span>' +
          '<span class="r num dim">' + fmtPct(x.mdd) + '</span>' +
          '<span class="r num dim">' + x.trades + '</span></div>';
      }).join('') + '</div>';

    if (d.bestTrades && d.bestTrades.length) {
      html += '<div class="section-title"><h2>最近成交</h2><span class="hint">模拟撮合</span></div>';
      html += '<div class="table-card">' + d.bestTrades.slice(0, 8).map(function (t) {
        return '<div class="trow" style="grid-template-columns:1.2fr .7fr 1fr .8fr">' +
          '<span class="dim" style="font-size:12px">' + fmtTime(t.t) + '</span>' +
          '<span class="' + (t.side === 'buy' ? 'up-c' : 'down-c') + '" style="font-size:12.5px;font-weight:560">' + (t.side === 'buy' ? '买入' : '卖出') + '</span>' +
          '<span class="r num">' + fmtPrice(t.price) + '</span>' +
          '<span class="r num dim">' + Math.round(t.notional) + '</span></div>';
      }).join('') + '</div>';
    }

    html += '<p class="dim" style="font-size:11.5px;line-height:1.6;margin:16px 2px 4px">' +
      '回测区间 ' + d.bars + ' 根 1H K 线，含手续费与滑点，信号收盘确认、下一根开盘成交。</p>';

    openSheet(html);
  }

  function dstat(big, label, cls) {
    return '<div class="dstat"><b class="' + (cls || '') + '">' + big + '</b><span>' + label + '</span></div>';
  }

  function openRuleDetail(ruleId) {
    var rule = B.RULES.filter(function (r) { return r.id === ruleId; })[0];
    if (!rule) return;
    var w = S.windowId;
    var html = '<div class="sheet-grip"></div>' +
      '<div class="sheet-head"><div><h3>' + esc(rule.name) + '</h3>' +
      '<div class="dim" style="font-size:12.5px;margin-top:2px">' + esc(rule.family) + ' · ' + esc(rule.params) + '</div></div>' +
      '<button class="sheet-close" data-act="close">完成</button></div>';
    html += '<p style="font-size:13.5px;line-height:1.72;color:var(--text-2);margin:12px 0 4px">' + esc(rule.desc) + '</p>';

    html += '<div class="section-title"><h2>' + WIN_LABEL[w] + '逐币表现</h2></div>';
    html += '<div class="table-card"><div class="trow head"><span>币种</span><span>收益 / 回撤</span><span class="r">交易</span><span class="r">胜率</span></div>';
    Object.keys(S.result.symbols).forEach(function (sym) {
      var row = S.result.symbols[sym].windows[w].rows.filter(function (r) { return r.id === ruleId; })[0];
      if (!row) return;
      html += '<div class="trow"><span><b>' + sym + '</b></span>' +
        '<span class="num"><b class="' + pctClass(row.ret) + '">' + fmtPct(row.ret) + '</b> <span class="dim">/ ' + fmtPct(row.mdd) + '</span></span>' +
        '<span class="r num dim">' + row.trades + '</span>' +
        '<span class="r num dim">' + winTxt(row) + '</span></div>';
    });
    html += '</div>';

    html += '<div class="section-title"><h2>跨区间一致性</h2><span class="hint">5 币平均收益</span></div>';
    html += '<div class="table-card"><div class="trow head"><span>区间</span><span class="r">平均收益</span><span class="r">回撤</span><span class="r">胜率</span></div>';
    WIN_IDS.forEach(function (id) {
      var rr = (S.result.ruleRanking[id] || []).filter(function (x) { return x.id === ruleId; })[0];
      if (!rr) return;
      html += '<div class="trow"><span>' + WIN_LABEL[id] + '</span>' +
        '<span class="r num ' + pctClass(rr.ret) + '">' + fmtPct(rr.ret) + '</span>' +
        '<span class="r num dim">' + fmtPct(-rr.mdd) + '</span>' +
        '<span class="r num dim">' + winTxt(rr) + '</span></div>';
    });
    html += '</div>';

    openSheet(html);
  }

  function openSheet(html) {
    var sheet = $('#sheet');
    sheet.innerHTML = html;
    sheet.scrollTop = 0;
    $('#sheetMask').classList.add('on');
    sheet.classList.add('on');
    document.body.classList.add('sheet-open');
  }
  function closeSheet() {
    $('#sheetMask').classList.remove('on');
    $('#sheet').classList.remove('on');
    document.body.classList.remove('sheet-open');
  }

  /* ---------------- 价格微刷新 ---------------- */
  function renderPriceBits() {
    // 只更新价格文本，避免整页重绘导致的滚动跳动
    Object.keys(S.quotes).forEach(function (sym) {
      var q = S.quotes[sym];
      var t = document.querySelector('[data-price-txt="' + sym + '"]');
      if (t) t.textContent = fmtPrice(q.last);
      var c = document.querySelector('[data-price="' + sym + '"]');
      if (c) {
        c.className = 'chip num ' + (q.chg24 >= 0 ? 'up' : 'down');
        c.textContent = (q.chg24 >= 0 ? '+' : '') + q.chg24.toFixed(2) + '%';
      }
    });
  }

  /* ---------------- 定时器 ---------------- */
  function setupTimers() {
    clearInterval(S.timer); clearInterval(S.candleTimer);
    S.timer = setInterval(function () {
      if (document.hidden) return;
      refreshQuotes();
    }, Math.max(10, S.settings.refreshSec) * 1000);
    S.candleTimer = setInterval(function () {
      if (document.hidden || S.loading) return;
      syncData();
    }, Math.max(3, S.settings.candleRefreshMin) * 60 * 1000);
  }

  /* ---------------- 事件 ---------------- */
  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-act]');
    if (!el) return;
    var act = el.getAttribute('data-act');
    if (act === 'win') {
      S.windowId = el.getAttribute('data-win');
      render();
    } else if (act === 'detail') {
      openDetail(el.getAttribute('data-sym'));
    } else if (act === 'rule') {
      openRuleDetail(el.getAttribute('data-rule'));
    } else if (act === 'close') {
      closeSheet();
    } else if (act === 'retry') {
      syncData();
    } else if (act === 'resync') {
      M.clearCache();
      toast('缓存已清空，重新采集…');
      syncData();
    } else if (act === 'clear') {
      var n = M.clearCache();
      toast('已清理 ' + n + ' 个币种缓存');
      renderSettings();
    }
  });

  $('#sheetMask').addEventListener('click', closeSheet);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeSheet(); });

  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (btn) {
    btn.addEventListener('click', function () {
      Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) { b.classList.remove('is-active'); });
      btn.classList.add('is-active');
      S.view = btn.getAttribute('data-view');
      history.replaceState(null, '', '#' + S.view);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      render();
    });
  });

  $('#btnRefresh').addEventListener('click', function () {
    var b = this;
    if (S.loading) { toast('正在采集中…'); return; }
    b.classList.add('spinning');
    refreshQuotes();
    syncData().then(function () { b.classList.remove('spinning'); });
    setTimeout(function () { b.classList.remove('spinning'); }, 1500);
  });

  window.addEventListener('scroll', function () {
    $('#view').parentNode.querySelector('.topbar').classList.toggle('stuck', window.scrollY > 6);
  }, { passive: true });

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && Date.now() - S.lastSync > 60000) refreshQuotes();
  });

  /* ---------------- 启动 ---------------- */
  function applyHash() {
    var h = (location.hash || '').replace('#', '');
    if (!h) return false;
    var parts = h.split('/');
    if (['rank', 'window', 'rules', 'settings'].indexOf(parts[0]) >= 0) S.view = parts[0];
    if (parts[1] && WIN_IDS.indexOf(parts[1]) >= 0) S.windowId = parts[1];
    if (parts[0] === 'detail' && parts[1]) { S.view = 'rank'; S.pendingDetail = parts[1]; }
    return true;
  }

  function boot() {
    loadSettings();
    applyHash();
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-view') === S.view);
    });
    updateStatus();
    var hadCache = bootFromCache();
    if (hadCache) {
      updateStatus();
      setTimeout(function () { syncData(); }, 600);
    } else {
      syncData();
    }
    setupTimers();
  }

  boot();
})();
