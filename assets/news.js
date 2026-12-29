/* CORE 最新动态：读 data/news.json（GitHub Actions 每天 03:00 刷新，正文已译成中文）
   点标题不再跳外链，直接在页内浮层展开全文 */
(function () {
  var card = document.getElementById('newsCard');
  var sub = document.getElementById('newsSub');
  if (!card) return;

  var items = [];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function pad(n) { return String(n).padStart(2, '0'); }
  function md(d) {
    if (!d) return '';
    var p = String(d).split('-');
    if (p.length !== 3) return d;
    var y = +p[0], now = new Date().getFullYear();
    return (y !== now ? y + '年' : '') + (+p[1]) + '月' + (+p[2]) + '日';
  }

  function openNews(idx) {
    var it = items[idx];
    if (!it) return;
    var sheet = document.getElementById('sheet');
    var mask = document.getElementById('sheetMask');
    var title = document.getElementById('sheetTitle');
    var body = document.getElementById('sheetBody');
    if (!sheet || !body) return;

    title.textContent = 'CORE 动态';
    var paras = (it.body || []).map(function (p) { return '<p class="news-p">' + esc(p) + '</p>'; }).join('');
    body.innerHTML =
      '<div class="news-detail">' +
        '<h3 class="news-detail-title">' + esc(it.title) + '</h3>' +
        '<div class="news-detail-meta">' + esc(it.author || it.source || '网络') +
          (it.source && it.author && it.source !== it.author ? ' · ' + esc(it.source) : '') +
          (it.date ? ' · ' + md(it.date) : '') + ' · 中文译文</div>' +
        '<div class="news-detail-body">' + (paras || '<p class="news-p dim">本篇暂无正文。</p>') + '</div>' +
        (it.url ? '<div class="news-src"><a href="' + esc(it.url) + '" target="_blank" rel="noopener noreferrer">查看原文 · ' + esc(it.url.replace(/^https?:\/\//, '').slice(0, 42)) + '</a></div>' : '') +
      '</div>';
    if (mask) mask.classList.add('on');
    sheet.classList.add('on');
    sheet.scrollTop = 0;
  }

  card.addEventListener('click', function (ev) {
    var li = ev.target.closest('[data-news]');
    if (!li) return;
    ev.preventDefault();
    openNews(+li.getAttribute('data-news'));
  });

  fetch('data/news.json?cb=' + Date.now(), { cache: 'no-store' })
    .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function (d) {
      items = ((d && d.items) || []).slice(0, 5);
      if (!items.length) { card.innerHTML = '<div class="foot-note" style="border-top:0">暂无更新，下一次自动刷新在 03:00。</div>'; return; }
      var html = '<ul class="news-list">';
      items.forEach(function (it, i) {
        html += '<li class="news-item" data-news="' + i + '">' +
          '<div class="news-title">' + esc(it.title) + '</div>' +
          '<div class="news-meta">' + esc(it.author || it.source || '') + (it.date ? ' · ' + md(it.date) : '') +
            ' · <span class="news-open">展开全文</span></div></li>';
      });
      html += '</ul>';
      var sm = (d && d.sources) || null;
      var staleH = d.updatedAt ? (Date.now() / 1000 - d.updatedAt) / 3600 : 0;
      if (sm) {
        var parts = [];
        if (sm['官方X'] != null) parts.push('官方 X ' + sm['官方X'] + ' 条' + (sm['候选X'] ? '（候选 ' + sm['候选X'] + '）' : ''));
        if (sm['官方博客'] != null) parts.push('官方博客 ' + sm['官方博客'] + ' 条' + (sm['候选博客'] ? '（候选 ' + sm['候选博客'] + '）' : ''));
        if (sm['媒体补充']) parts.push('媒体补充 ' + sm['媒体补充'] + ' 条');
        if (parts.length) html += '<div class="foot-note" style="border-top:0;margin-top:2px">本条列表来源：' + parts.join(' · ') +
          (/blocked/.test(sm['X通道'] || '') ? '（X 通道被平台限流，未取到原帖）' : '') +
          (staleH > 30 ? '（近 ' + Math.round(staleH / 24) + ' 天未取到新帖，沿用上次成功抓取的版本）' : '') + '</div>';
      }
      card.innerHTML = html;
      if (sub && d.updatedAt) {
        var t = new Date(d.updatedAt * 1000);
        sub.textContent = '官方博客 + 官方 X · 每天 03:00 更新 · 最多 5 条，旧的自动清除 · 全文中文、点开就地阅读 · 上次刷新 ' +
          (t.getMonth() + 1) + '/' + t.getDate() + ' ' + pad(t.getHours()) + ':' + pad(t.getMinutes()) +
          (staleH > 30 ? '（近 ' + Math.round(staleH / 24) + ' 天无新帖，沿用上一版）' : '');
      }
    })
    .catch(function () {
      card.innerHTML = '<div class="foot-note" style="border-top:0">动态暂时读取失败，请稍后刷新。</div>';
    });
})();
