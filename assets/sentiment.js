/* 市场情绪 · 恐慌贪婪指数：读 data/sentiment.json（每天随新闻一起刷新一次） */
(function () {
  var card = document.getElementById('fngCard');
  var note = document.getElementById('fngNote');
  var valEl = document.getElementById('fngValue');
  var labEl = document.getElementById('fngLabel');
  var chart = document.getElementById('fngChart');
  var cmpEl = document.getElementById('fngCmp');
  if (!card || !chart) return;

  function color(v) {
    if (v <= 24) return '#0a84ff';
    if (v <= 49) return '#5ac8fa';
    if (v === 50) return '#8e8e93';
    if (v <= 74) return '#ff9f0a';
    return '#ff3b30';
  }
  function pad(n) { return String(n).padStart(2, '0'); }

  function drawLine(hist) {
    var W = 320, H = 78, PAD = 6;
    var n = hist.length;
    if (n < 2) return '';
    var x = function (i) { return PAD + i * (W - PAD * 2) / (n - 1); };
    var y = function (v) { return H - PAD - (v / 100) * (H - PAD * 2); };
    var line = hist.map(function (h, i) { return (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(h.v).toFixed(1); }).join(' ');
    var area = line + ' L' + x(n - 1).toFixed(1) + ' ' + (H - PAD) + ' L' + x(0).toFixed(1) + ' ' + (H - PAD) + ' Z';
    var c = color(hist[n - 1].v);
    var dot = '<circle cx="' + x(n - 1).toFixed(1) + '" cy="' + y(hist[n - 1].v).toFixed(1) + '" r="3.2" fill="' + c + '"/>';
    return '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" class="fng-svg">' +
      '<line x1="0" y1="' + y(75).toFixed(1) + '" x2="' + W + '" y2="' + y(75).toFixed(1) + '" stroke="#e5e5ea" stroke-width="1" stroke-dasharray="3 3"/>' +
      '<line x1="0" y1="' + y(25).toFixed(1) + '" x2="' + W + '" y2="' + y(25).toFixed(1) + '" stroke="#e5e5ea" stroke-width="1" stroke-dasharray="3 3"/>' +
      '<path d="' + area + '" fill="' + c + '" opacity="0.10"/>' +
      '<path d="' + line + '" fill="none" stroke="' + c + '" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>' +
      dot + '</svg>';
  }

  fetch('data/sentiment.json?cb=' + Date.now(), { cache: 'no-store' })
    .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function (d) {
      var v = Number(d && d.value);
      if (!isFinite(v)) throw new Error('bad data');
      var c = color(v);
      valEl.textContent = v;
      valEl.style.color = c;
      labEl.textContent = (d.label || '') + ' · ' + (d.asOf || '');
      labEl.style.color = c;

      var hist = (d.history || []).slice(-30);
      chart.innerHTML = drawLine(hist);

      if (cmpEl && hist.length > 7) {
        var w1 = hist[hist.length - 8].v, m1 = hist[0].v;
        cmpEl.innerHTML = '7 天前 <b style="color:' + color(w1) + '">' + w1 + '</b> · 30 天前 <b style="color:' + color(m1) + '">' + m1 + '</b>';
      }
      if (note && d.updatedAt) {
        var t = new Date(d.updatedAt * 1000);
        note.textContent = '每天更新一次 · 上次刷新 ' + (t.getMonth() + 1) + '/' + t.getDate() + ' ' + pad(t.getHours()) + ':' + pad(t.getMinutes());
      }
    })
    .catch(function () {
      labEl.textContent = '指数暂时读取失败';
    });
})();
