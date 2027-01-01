/* CORE 链上四表：读 data/core_chain.json
   1 销毁/黑洞累计  2 BTC 委托量  3 质押池锁仓 CORE  4 出块节点（活跃/候选）
   四个栏目都由 GitHub Actions 每天错峰刷新一次（各占一个时段） */
(function () {
  var url = 'data/core_chain.json?cb=' + Date.now();
  var S = [
    { key: 'burn', el: 'ccBurn', color: '#ff453a', unit: 'CORE', dp: 2, name: '黑洞地址累计' },
    { key: 'btc', el: 'ccBtc', color: '#ff9f0a', unit: 'BTC', dp: 4, name: 'BTC 委托量' },
    { key: 'stake', el: 'ccStake', color: '#0a84ff', unit: 'CORE', dp: 0, name: '质押池锁仓', noCompact: true },
    { key: 'validators', el: 'ccVal', color: '#30d158', unit: '个', dp: 0, name: '活跃出块节点', ref: 31 }
  ];
  var LIMIT = 31; // 官方设计：每轮按混合分选出前 31 名进入出块集合

  function fmt(v, dp, compact) {
    if (v == null || !isFinite(v)) return '—';
    if (compact && Math.abs(v) >= 1e9) return (v / 1e9).toFixed(2) + 'B';
    if (compact && Math.abs(v) >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    return v.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
  }
  function pad(n) { return String(n).padStart(2, '0'); }
  function md(ts) { var d = new Date(ts * 1000); return (d.getMonth() + 1) + '/' + d.getDate(); }
  function stamp(ts) {
    if (!ts) return '—';
    var d = new Date(ts * 1000);
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function spark(series, color, ref) {
    var pts = (series || []).slice(-180);
    if (!pts.length) return '';
    var W = 340, H = 84, P = 8, n = pts.length;
    var vals = pts.map(function (p) { return p[1]; });
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    if (ref) { lo = Math.min(lo, ref * 0.9); hi = Math.max(hi, ref * 1.03); }
    if (hi === lo) { hi = lo + Math.max(1, Math.abs(lo) * 0.02); }
    var x = function (i) { return n === 1 ? W / 2 : P + i * (W - P * 2) / (n - 1); };
    var y = function (v) { return H - P - (v - lo) / (hi - lo) * (H - P * 2); };
    var line = pts.map(function (p, i) { return (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p[1]).toFixed(1); }).join(' ');
    var area = line + ' L' + x(n - 1).toFixed(1) + ' ' + (H - P) + ' L' + x(0).toFixed(1) + ' ' + (H - P) + ' Z';
    var out = '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" class="cc-svg-in">';
    if (ref) {
      out += '<line x1="0" y1="' + y(ref).toFixed(1) + '" x2="' + W + '" y2="' + y(ref).toFixed(1) + '" stroke="#d9d9de" stroke-width="1" stroke-dasharray="4 3"/>';
    }
    out += '<path d="' + area + '" fill="' + color + '" opacity="0.10"/>';
    out += '<path d="' + line + '" fill="none" stroke="' + color + '" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"/>';
    if (n === 1) {
      var ay = y(vals[0]).toFixed(1);
      out += '<line x1="' + P + '" y1="' + ay + '" x2="' + (W - P) + '" y2="' + ay + '" stroke="' + color + '" stroke-width="1.4" stroke-dasharray="5 4" opacity="0.55"/>';
      out += '<circle cx="' + x(0).toFixed(1) + '" cy="' + ay + '" r="3.2" fill="' + color + '"/>';
    }
    else out += '<circle cx="' + x(n - 1).toFixed(1) + '" cy="' + y(vals[n - 1]).toFixed(1) + '" r="3.2" fill="' + color + '"/>';
    out += '</svg>';
    return out;
  }

  function render(cfg, mod, official) {
    var root = document.getElementById(cfg.el);
    if (!root) return;
    var series = (mod && mod.series) || [];
    var last = series.length ? series[series.length - 1] : null;
    var note = root.querySelector('.muted-note');
    var valEl = root.querySelector('.cc-value');
    var delEl = root.querySelector('.cc-delta');
    var boxEl = root.querySelector('.cc-chart-box');
    var axisEl = root.querySelector('.cc-axis');

    if (!last) {
      valEl.textContent = '—';
      delEl.textContent = '等待首次采集';
      return;
    }

    var v = last[1];
    if (cfg.key === 'validators') {
      var cand = official && official.totalCandidate;
      valEl.innerHTML = v + '<span class="cc-sub">/' + LIMIT + '</span>';
      delEl.innerHTML = '候选节点 <b>' + (cand || '—') + '</b> 个 · 设计席位 ' + LIMIT;
    } else {
      valEl.textContent = fmt(v, cfg.dp, !cfg.noCompact && cfg.key !== 'burn');
      // 7 天前对比
      var back = null;
      for (var i = series.length - 1; i >= 0; i--) {
        if (last[0] - series[i][0] >= 7 * 86400 - 3600) { back = series[i]; break; }
      }
      if (!back && series.length > 1) back = series[0];
      if (back && back[1]) {
        var dv = v - back[1], pct = back[1] ? dv / back[1] * 100 : 0;
        var cls = dv > 0 ? 'up' : (dv < 0 ? 'down' : 'dim');
        var sign = dv > 0 ? '+' : '';
        delEl.innerHTML = '<span class="' + cls + '">' + sign + fmt(dv, cfg.dp) + '（' + sign + pct.toFixed(1) + '%）</span> <span class="dim">近 ' + Math.round((last[0] - back[0]) / 86400) + ' 天</span>';
      } else {
        delEl.innerHTML = '<span class="dim">历史累积中，暂无可比基准</span>';
      }
    }

    if (boxEl) boxEl.innerHTML = spark(series, cfg.color, cfg.ref);
    if (axisEl) {
      var first = series[0];
      axisEl.innerHTML = '<span>' + md(first[0]) + ' 起 · 区间 ' + fmt(Math.min.apply(null, series.map(function (p) { return p[1]; })), cfg.dp) +
        ' – ' + fmt(Math.max.apply(null, series.map(function (p) { return p[1]; })), cfg.dp) + '</span><span>' + md(last[0]) + '</span>';
    }
    if (note) note.textContent = '每天一次 · 上次刷新 ' + stamp(mod.updatedAt);
  }

  function bindOfficial() { }

  fetch(url, { cache: 'no-store' })
    .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function (d) {
      var mods = d.modules || {};
      var off = d.official || {};
      S.forEach(function (cfg) { render(cfg, mods[cfg.key], off); });
      // 补充官方口径到脚注
      var f1 = document.getElementById('ccStakeFoot');
      if (f1 && off.coinPower) {
        f1.innerHTML = '口径：ValidatorSet 合约（0x…1000）实际余额，包含验证人自质押、委托人质押与尚未领取的奖励——曲线为「锁在质押池里的 CORE」。官方「有效质押（coinPower）」当前为 <b>' +
          fmt(off.coinPower, 0) + ' CORE</b>（不含未生效部分与奖励）。每日回补快照，最多保留 400 天。';
      }
      var f2 = document.getElementById('ccValFoot');
      if (f2 && off.activeCandidate) {
        f2.innerHTML = '口径：活跃出块节点＝当前轮次共识集合人数（官方 candidate_statistics 的 activeCandidate，与链上 ValidatorSet 一致）。官方规则是每轮（1 天）按混合分选出前 <b>' + LIMIT + '</b> 名进入出块集合，所以「满员」是 ' + LIMIT + '；当前候选节点 ' + off.totalCandidate + ' 个、活跃 ' + off.activeCandidate + ' 个。第 ' + (off.roundTag || '—') + ' 轮。';
      }
      var f3 = document.getElementById('ccBtcFoot');
      if (f3 && off.btc) {
        f3.innerHTML = '口径：Core 官方只在质押接口公布 btcPower（BTC 委托算力），按 1e8 折算即 BTC 数量；当前 <b>' + fmt(off.btc, 4) + ' BTC</b>。官方不提供历史序列，因此本曲线自 2027-01-02 起逐日累积，越往后越能看出趋势。';
      }
      var f4 = document.getElementById('ccBurnFoot');
      if (f4) {
        f4.innerHTML = '口径说明：Core 没有独立的销毁机制——没有 baseFee 燃烧，2025-12 官方路线图写的是「收入→CORE 回购」而不是销毁。因此这里画的是链上真实可查的「黑洞地址累计」：打款到 0x…dEaD 与零地址、永远无法再动用的 CORE 余额。当前 ' +
          fmt((d.modules && d.modules.burn && d.modules.burn.series.length ? d.modules.burn.series.slice(-1)[0][1] : null), 2) + ' CORE。';
      }
    })
    .catch(function () {
      S.forEach(function (cfg) {
        var root = document.getElementById(cfg.el);
        if (!root) return;
        var v = root.querySelector('.cc-value');
        if (v) v.textContent = '—';
        var dl = root.querySelector('.cc-delta');
        if (dl) dl.textContent = '数据暂时读取失败';
      });
    });
})();
