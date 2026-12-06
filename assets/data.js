/* ===========================================================
   data.js — 行情采集层
   主源：欧易 OKX 公共行情（/api/v5）
   备源：Gate.io 现货行情（同币对、价格与欧易同源联动）
   说明：中国大陆网络对 www.okx.com 做了 DNS 屏蔽，页面会自动降级到
        备源；若你自建了欧易代理（deploy/okx-proxy-worker.js），
        可在「设置」里填入代理地址，即可全程走欧易官方行情。
   =========================================================== */
(function (global) {
  'use strict';

  var HOUR = 3600 * 1000;
  var DAY = 24 * HOUR;

  var SYMBOLS = [
    { sym: 'CORE', name: 'Core DAO',     okx: 'CORE-USDT', gate: 'CORE_USDT', hue: 18 },
    { sym: 'MERL', name: 'Merlin Chain', okx: 'MERL-USDT', gate: 'MERL_USDT', hue: 268 },
    { sym: 'STX',  name: 'Stacks',       okx: 'STX-USDT',  gate: 'STX_USDT',  hue: 210 },
    { sym: 'BABY', name: 'Babylon',      okx: 'BABY-USDT', gate: 'BABY_USDT', hue: 330 },
    { sym: 'MMT',  name: 'MMT',          okx: 'MMT-USDT',  gate: 'MMT_USDT',  hue: 160 },
    { sym: 'ZBCN', name: 'Zebec Network',okx: 'ZBCN-USDT', gate: 'ZBCN_USDT', hue: 190 }
  ];

  var SOURCE_LABEL = {
    edge: '云端自动采集',
    okx: '欧易 OKX 官方行情',
    proxy: '欧易 OKX（自建代理）',
    gate: 'Gate 备线行情（与欧易同源联动）',
    cache: '本地缓存'
  };

  /* ---------------- 云端采集数据（GitHub 定时任务写入 data/） ---------------- */
  var EDGE_DIR = (function () {
    try { return location.pathname.replace(/[^\/]*$/, '') || '/'; }
    catch (e) { return '/'; }
  })();

  function edgeUrl(p) { return EDGE_DIR + 'data/' + p; }

  function edgeStamp(sec) { return Math.floor(Date.now() / (sec * 1000)); }

  function edgeSnapshot() {
    return fetchJSON(edgeUrl('snapshot.json') + '?v=' + edgeStamp(300), 9000).then(function (j) {
      if (!j || !j.coins || !Object.keys(j.coins).length) throw new Error('empty snapshot');
      return j;
    });
  }

  function edgeCandles(sym, need) {
    return fetchJSON(edgeUrl('k/' + sym + '.json') + '?v=' + edgeStamp(3600), 25000).then(function (j) {
      if (!j || !Array.isArray(j.rows) || !j.rows.length) throw new Error('no candles');
      var rows = j.rows.map(function (r) {
        return { t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] };
      });
      if (need && rows.length > need) rows = rows.slice(rows.length - need);
      return rows;
    });
  }

  /* ---------------- 基础工具 ---------------- */
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function todayKey() {
    var d = new Date();
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }

  var Stats = {
    read: function () {
      try {
        var o = JSON.parse(localStorage.getItem('mkt:stats') || 'null');
        if (!o || o.date !== todayKey()) return { date: todayKey(), count: 0, errors: 0 };
        return o;
      } catch (e) { return { date: todayKey(), count: 0, errors: 0 }; }
    },
    bump: function (n) {
      var s = this.read();
      s.count += (n || 1);
      try { localStorage.setItem('mkt:stats', JSON.stringify(s)); } catch (e) {}
      return s.count;
    },
    error: function () {
      var s = this.read();
      s.errors += 1;
      s.count += 1;
      try { localStorage.setItem('mkt:stats', JSON.stringify(s)); } catch (e) {}
    }
  };

  var _lastReqAt = 0;
  var _edgeSnap = null;
  var _minGap = 130; // 同一时刻只发一个请求，间隔 ≥130ms，远离免费限频

  function throttle() {
    var wait = Math.max(0, _minGap - (Date.now() - _lastReqAt));
    _lastReqAt = Date.now() + wait;
    return wait ? sleep(wait) : Promise.resolve();
  }

  function fetchJSON(url, timeout) {
    var ctrl = new AbortController();
    var tid = setTimeout(function () { ctrl.abort(); }, timeout || 12000);
    return fetch(url, { signal: ctrl.signal, cache: 'no-store', headers: { 'Accept': 'application/json' } })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (j) { clearTimeout(tid); return j; })
      .catch(function (e) { clearTimeout(tid); throw e; });
  }

  /* ---------------- 数据源探测 ---------------- */
  function detectSource(pref, proxyBase) {
    proxyBase = (proxyBase || '').trim().replace(/\/+$/, '');
    function ok(base, timeout) {
      return fetchJSON(base + '/api/v5/public/time', timeout).then(function (j) {
        if (!j || j.code !== '0') throw new Error('bad');
        return true;
      });
    }
    function okEdge() {
      return edgeSnapshot().then(function (j) {
        if (Date.now() - (j.ts || 0) > 24 * HOUR) throw new Error('stale');
        _edgeSnap = j;
        return true;
      });
    }
    if (pref === 'gate') return Promise.resolve('gate');
    if (pref === 'edge') {
      return okEdge().then(function () { return 'edge'; }).catch(function () { return 'gate'; });
    }
    if (pref === 'proxy') {
      if (!proxyBase) return Promise.resolve('gate');
      return ok(proxyBase, 6000).then(function () { return 'proxy'; }, function () { return 'gate'; });
    }
    if (pref === 'okx') {
      return ok('https://www.okx.com', 5000).then(function () { return 'okx'; }, function () { return 'gate'; });
    }
    // auto：先试云端采集数据（同源、快、纯欧易），再试欧易直连，最后 Gate
    return okEdge()
      .then(function () { return 'edge'; })
      .catch(function () {
        return ok('https://www.okx.com', 3500)
          .then(function () { return 'okx'; })
          .catch(function () {
            if (proxyBase) {
              return ok(proxyBase, 5000).then(function () { return 'proxy'; }).catch(function () { return 'gate'; });
            }
            return 'gate';
          });
      });
  }

  function baseOf(src, proxyBase) {
    if (src === 'edge') return '';
    if (src === 'okx') return 'https://www.okx.com';
    if (src === 'proxy') return (proxyBase || '').trim().replace(/\/+$/, '');
    return 'https://api.gateio.ws';
  }

  /* ---------------- K 线：Gate ---------------- */
  // Gate 返回 [ts, quoteVol, close, high, low, open, baseVol, closed]
  function gateCandles(pair, opts) {
    opts = opts || {};
    var need = opts.need || 1000;
    var out = [];
    var to = Math.floor((opts.endTs || Date.now()) / 1000);

    function step() {
      if (out.length >= need) return Promise.resolve(out);
      var url = 'https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=' + pair +
        '&interval=4h&limit=1000&to=' + to;
      return throttle()
        .then(function () { return fetchJSON(url, 15000); })
        .then(function (rows) {
          Stats.bump(1);
          if (!Array.isArray(rows) || !rows.length) return out;
          var parsed = [];
          for (var i = 0; i < rows.length; i++) {
            var r = rows[i];
            parsed.push({
              t: (+r[0]) * 1000,
              o: +r[5], h: +r[3], l: +r[4], c: +r[2], v: +r[1]
            });
          }
          parsed.sort(function (a, b) { return a.t - b.t; });
          out = parsed.concat(out);
          var oldestTs = Math.floor(parsed[0].t / 1000);
          if (rows.length < 1000 || oldestTs >= to) return out;
          to = oldestTs;
          return step();
        })
        .catch(function (e) { Stats.error(); throw e; });
    }
    return step();
  }

  /* ---------------- K 线：OKX ---------------- */
  function okxCandles(base, inst, opts) {
    opts = opts || {};
    var need = opts.need || 1000;
    var out = [];
    var after = opts.endTs || Date.now();
    var reqGap = 110;

    function step() {
      if (out.length >= need) return Promise.resolve(out);
      var url = base + '/api/v5/market/history-candles?instId=' + inst + '&bar=4H&limit=100&after=' + (after - 1);
      return throttle().then(function () { return sleep(reqGap); })
        .then(function () { return fetchJSON(url, 15000); })
        .then(function (j) {
          Stats.bump(1);
          if (!j || j.code !== '0' || !j.data || !j.data.length) return out;
          var parsed = j.data.map(function (r) {
            return { t: +r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[7] };
          });
          parsed.sort(function (a, b) { return a.t - b.t; });
          out = parsed.concat(out);
          var oldest = parsed[0].t;
          if (j.data.length < 100 || oldest >= after) return out;
          after = oldest;
          return step();
        })
        .catch(function (e) { Stats.error(); throw e; });
    }
    return step();
  }

  /* ---------------- 缓存 ---------------- */
  var CACHE_PREFIX = 'mkt:candles:v4:';

  function readCache(sym) {
    try {
      var raw = localStorage.getItem(CACHE_PREFIX + sym);
      if (!raw) return null;
      var o = JSON.parse(raw);
      if (!o || !o.rows || !o.rows.length) return null;
      return {
        updated: o.updated || 0,
        src: o.src || '',
        rows: o.rows.map(function (r) {
          return { t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] };
        })
      };
    } catch (e) { return null; }
  }

  function writeCache(sym, src, rows) {
    try {
      var packed = { updated: Date.now(), src: src, rows: rows.map(function (c) {
        return [c.t, c.o, c.h, c.l, c.c, (+c.v).toFixed(2) * 1];
      }) };
      localStorage.setItem(CACHE_PREFIX + sym, JSON.stringify(packed));
      return true;
    } catch (e) { return false; }
  }

  function mergeRows(a, b) {
    var map = {};
    for (var i = 0; i < a.length; i++) map[a[i].t] = a[i];
    for (var j = 0; j < b.length; j++) map[b[j].t] = b[j];
    var out = Object.keys(map).map(function (k) { return map[k]; });
    out.sort(function (x, y) { return x.t - y.t; });
    return out;
  }

  /* ---------------- 行情快照 ---------------- */
  function fetchQuotes(src, base, asOf) {
    if (src === 'edge') {
      return edgeSnapshot().then(function (j) {
        _edgeSnap = j;
        var list = Object.keys(j.coins).map(function (k) {
          var c = j.coins[k];
          return {
            sym: c.sym || k, last: +c.last, chg24: +c.chg24,
            high: +c.high, low: +c.low, vol: +c.vol
          };
        });
        return packQuotes(list, j.ts || asOf);
      }).catch(function () { Stats.error(); return {}; });
    }
    if (src === 'gate') {
      return Promise.all(SYMBOLS.map(function (s) {
        var url = 'https://api.gateio.ws/api/v4/spot/tickers?currency_pair=' + s.gate;
        return throttle().then(function () { return fetchJSON(url, 12000); })
          .then(function (arr) {
            Stats.bump(1);
            var d = Array.isArray(arr) ? arr[0] : null;
            if (!d) return null;
            return {
              sym: s.sym,
              last: +d.last,
              chg24: +d.change_percentage,
              high: +d.high_24h,
              low: +d.low_24h,
              vol: +d.quote_volume
            };
          })
          .catch(function () { Stats.error(); return null; });
      })).then(function (list) { return packQuotes(list, asOf); });
    }
    // OKX：一次拿全部现货 ticker
    return throttle().then(function () {
      return fetchJSON(base + '/api/v5/market/tickers?instType=SPOT', 15000);
    }).then(function (j) {
      Stats.bump(1);
      var list = [];
      if (j && j.code === '0' && j.data) {
        var idx = {};
        j.data.forEach(function (d) { idx[d.instId] = d; });
        SYMBOLS.forEach(function (s) {
          var d = idx[s.okx];
          if (!d) return;
          var last = +d.last, open = +d.open24h;
          list.push({
            sym: s.sym, last: last,
            chg24: open ? (last / open - 1) * 100 : 0,
            high: +d.high24h, low: +d.low24h,
            vol: +d.volCcy24h
          });
        });
      }
      return packQuotes(list, asOf);
    }).catch(function () { Stats.error(); return {}; });
  }

  function packQuotes(list, fallbackAt) {
    var out = {};
    list.forEach(function (q) { if (q) { q.at = fallbackAt || Date.now(); out[q.sym] = q; } });
    return out;
  }

  /* ---------------- 主加载流程 ---------------- */
  /**
   * @param {Object} o { prefSource:'auto|okx|proxy|gate', proxy:'', months:12, forceFull:false,
   *                     onStatus(msg), onProgress(done,total), quotesOnly:false }
   */

  /* ---------------- 周期兜底：任何来源的 K 线统一对齐到 4H ---------------- */
  var AGG_MS = 4 * 3600 * 1000;
  function to4H(rows) {
    if (!rows || !rows.length) return rows;
    var out = [];
    for (var i = 0; i < rows.length; i++) {
      var c = rows[i];
      var k = Math.floor(c.t / AGG_MS) * AGG_MS;
      var last = out[out.length - 1];
      if (last && last.t === k) {
        if (c.h > last.h) last.h = c.h;
        if (c.l < last.l) last.l = c.l;
        last.c = c.c;
        last.v = (last.v || 0) + (c.v || 0);
      } else {
        out.push({ t: k, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v || 0 });
      }
    }
    return out;
  }

  function loadAll(o) {
    o = o || {};
    var months = o.months || 12;
    var need = Math.ceil(months * 30 * 6) + 24;   // 12 个月 4H 约 2190 根
    var srcInfo = { id: '', label: '', proxy: o.proxy || '' };

    return detectSource(o.prefSource, o.proxy).then(function (src) {
      srcInfo.id = src;
      srcInfo.label = SOURCE_LABEL[src];
      var base = baseOf(src, o.proxy);
      var candles = {};
      var errors = [];
      var total = SYMBOLS.length;
      var done = 0;

      if (o.onStatus) o.onStatus('行情源：' + srcInfo.label);

      var chain = Promise.resolve();
      SYMBOLS.forEach(function (s) {
        chain = chain.then(function () {
          if (o.onStatus) o.onStatus('采集中 ' + s.sym + '（' + (done + 1) + '/' + total + '）');
          var cached = readCache(s.sym);
          var fresh = cached && (Date.now() - cached.updated < 6 * HOUR) && cached.src === src;
          var startIdx = cached ? cached.rows.length : 0;

          var task;
          if (src === 'edge') {
            // 云端采集：一次请求拿到完整 12 个月，本地缓存只用来补更细的尾巴
            task = edgeCandles(s.sym, need).then(function (rows) {
              if (cached && cached.rows.length > 500) {
                var cacheLast = cached.rows[cached.rows.length - 1].t;
                var edgeLast = rows.length ? rows[rows.length - 1].t : 0;
                if (cacheLast > edgeLast) rows = mergeRows(rows, cached.rows).slice(-need);
              }
              return rows;
            });
          } else if (cached && cached.rows.length > 500) {
            // 增量：补最近 400 根，再向前补足所需长度
            var gap = cached.rows.length < need;
            task = (src === 'gate'
              ? gateCandles(s.gate, { need: 400 })
              : okxCandles(base, s.okx, { need: 400 })
            ).then(function (recent) {
              var merged = mergeRows(cached.rows, recent);
              if (gap) {
                var oldest = merged[0].t;
                return (src === 'gate'
                  ? gateCandles(s.gate, { need: need - merged.length, endTs: oldest })
                  : okxCandles(base, s.okx, { need: need - merged.length, endTs: oldest })
                ).then(function (older) { return mergeRows(older, merged); });
              }
              return merged;
            });
          } else {
            task = (src === 'gate'
              ? gateCandles(s.gate, { need: need })
              : okxCandles(base, s.okx, { need: need })
            );
          }

          return task.then(function (rows) {
            rows.sort(function (a, b) { return a.t - b.t; });
            // 只保留最近 need 根，避免缓存无限膨胀
            if (rows.length > need) rows = rows.slice(rows.length - need);
            candles[s.sym] = rows;
            writeCache(s.sym, src, rows);
            done++;
            if (o.onProgress) o.onProgress(done, total);
            return sleep(60);
          }).catch(function (e) {
            errors.push(s.sym + ': ' + e.message);
            if (cached && cached.rows.length > 500) {
              candles[s.sym] = cached.rows;
            }
            done++;
            if (o.onProgress) o.onProgress(done, total);
          });
        });
      });

      return chain.then(function () {
        // 统一把 1H 原始数据聚合成 4H，回测全部跑在 4 小时级别
        Object.keys(candles).forEach(function (k) { candles[k] = to4H(candles[k]); });
        if (o.quotesOnly) return { source: srcInfo, candles: candles, quotes: {}, errors: errors };
        return fetchQuotes(src, base).then(function (quotes) {
          return { source: srcInfo, candles: candles, quotes: quotes, errors: errors, at: Date.now() };
        });
      });
    });
  }

  /* ---------------- 缓存管理 ---------------- */
  function clearCache() {
    var n = 0;
    try {
      for (var i = localStorage.length - 1; i >= 0; i--) {
        var k = localStorage.key(i);
        if (k && k.indexOf(CACHE_PREFIX) === 0) { localStorage.removeItem(k); n++; }
      }
    } catch (e) {}
    return n;
  }

  function cacheInfo() {
    var rows = 0, bytes = 0, updated = 0;
    try {
      SYMBOLS.forEach(function (s) {
        var raw = localStorage.getItem(CACHE_PREFIX + s.sym);
        if (raw) { bytes += raw.length; var o = JSON.parse(raw); rows += (o.rows || []).length; updated = Math.max(updated, o.updated || 0); }
      });
    } catch (e) {}
    return { rows: rows, kb: Math.round(bytes / 1024), updated: updated };
  }

  global.Market = {
    SYMBOLS: SYMBOLS,
    SOURCE_LABEL: SOURCE_LABEL,
    HOUR: HOUR,
    DAY: DAY,
    loadAll: loadAll,
    to4H: to4H,
    detectSource: detectSource,
    fetchQuotes: fetchQuotes,
    stats: function () { return Stats.read(); },
    clearCache: clearCache,
    cacheInfo: cacheInfo,
    readCache: readCache
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = global.Market;
})(typeof window !== 'undefined' ? window : globalThis);
