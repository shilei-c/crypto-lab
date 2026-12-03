/* CORE 最新动态：读 data/news.json（由 GitHub Actions 每天 03:00 刷新） */
(function () {
  var card = document.getElementById('newsCard');
  var sub = document.getElementById('newsSub');
  if (!card) return;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function pad(n) { return String(n).padStart(2, '0'); }

  fetch('data/news.json?cb=' + Date.now(), { cache: 'no-store' })
    .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function (d) {
      var items = (d && d.items) || [];
      if (!items.length) { card.innerHTML = '<div class="foot-note" style="border-top:0">暂无更新，下一次自动刷新在 03:00。</div>'; return; }
      var html = '<ul class="news-list">';
      items.slice(0, 5).forEach(function (it) {
        html += '<li><a class="news-title" href="' + esc(it.url) + '" target="_blank" rel="noopener noreferrer">' + esc(it.title) + '</a>' +
          '<div class="news-meta">' + esc(it.source || '') + (it.date ? ' · ' + esc(it.date) : '') + '</div></li>';
      });
      html += '</ul>';
      card.innerHTML = html;
      if (sub && d.updatedAt) {
        var t = new Date(d.updatedAt * 1000);
        sub.textContent = '每天 03:00 自动更新 5 条 · 上次刷新 ' +
          (t.getMonth() + 1) + '/' + t.getDate() + ' ' + pad(t.getHours()) + ':' + pad(t.getMinutes());
      }
    })
    .catch(function () {
      card.innerHTML = '<div class="foot-note" style="border-top:0">动态暂时读取失败，请稍后刷新。</div>';
    });
})();
