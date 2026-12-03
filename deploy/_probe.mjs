const UA = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36' };
const get = async (u) => { try { const r = await fetch(u, { headers: UA, redirect: 'follow' }); return { ok: r.ok, status: r.status, text: await r.text() }; } catch (e) { return { ok: false, status: 0, text: 'ERR ' + e.message }; } };
const txt = (h) => h.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();

async function decodeGN(url) {
  const id = (url.match(/articles\/([^?]+)/) || [])[1];
  const page = await get('https://news.google.com/rss/articles/' + id);
  const sg = (page.text.match(/data-n-a-sg="([^"]+)"/) || [])[1];
  const ts = (page.text.match(/data-n-a-ts="([^"]+)"/) || [])[1];
  console.log('  gn page', page.status, 'sg', !!sg, 'ts', !!ts);
  if (!sg || !ts) return null;
  const inner = JSON.stringify(['garturlreq', [['X', 'X', ['X', 'X'], null, null, 1, 1, 'US:en', null, 1, null, null, null, null, null, 0, 1], 'X', 'X', 1, [1, 1, 1], 1, 1, null, 0, 0, null, 0], id, Number(ts), sg]);
  const freq = JSON.stringify([[['Fbv4je', inner, null, 'generic']]]);
  const r = await fetch('https://news.google.com/_/DotsSplashUi/data/batchexecute', {
    method: 'POST',
    headers: { 'user-agent': UA['User-Agent'] ? UA['User-Agent'] : UA['user-agent'], 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body: 'f.req=' + encodeURIComponent(freq)
  });
  const t = await r.text();
  console.log('  batch', r.status, t.slice(0, 120).replace(/\s+/g, ' '));
  const m = t.match(/https?:\/\/(?!(?:news|www|accounts|policies|support)\.google)[^\\"\s]+/);
  return m ? m[0] : null;
}

const ids = [
  'https://news.google.com/rss/articles/CBMiWkFVX3lxTFBTTWtHbTFTQTloUTRsMVBmSzR1YU1RQnRyMjBnX1BzaUwxb3p5WEtiZU56andacDFGOEplLXJ2d3hNb2pVNWctVi1MSHZnTWpLN00tUWZ4REhZQQ?oc=5',
  'https://news.google.com/rss/articles/CBMiV0FVX3lxTE9RX05rM0NGaTY5cl9GVnItcVpGZW9mSy1HU2F6SnBGYVBOS1J0LWRtWXZxalBjQTBhWXJfTnF3TlNrWkZ2UkVFdFo4cVN4bFdIeTlhWTlUOA?oc=5'
];
for (const u of ids) {
  const real = await decodeGN(u);
  console.log('DECODED', real);
  if (!real) continue;
  const a = await get(real);
  const ps = [...a.text.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map(m => txt(m[1])).filter(x => x.length > 60);
  console.log('  article', a.status, 'paras', ps.length, '|', (ps[0] || '').slice(0, 100));
  // 翻译第一段
  const mm = await fetch('https://api.mymemory.translated.net/get?q=' + encodeURIComponent(ps.slice(0, 2).join(' ').slice(0, 450)) + '&langpair=en|zh-CN&de=crypto-lab@users.noreply.github.com');
  const j = await mm.json().catch(() => null);
  console.log('  mm:', String(j && j.responseData && j.responseData.translatedText).slice(0, 120));
}
