const UA = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36' };
const get = async (u, t = 20000) => { try { const r = await fetch(u, { headers: UA, redirect: 'follow', signal: AbortSignal.timeout(t) }); return { ok: r.ok, status: r.status, text: await r.text() }; } catch (e) { return { ok: false, status: 0, text: 'ERR ' + e.message }; } };
const txt = (h) => h.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();

async function decodeGN(url) {
  const id = (url.match(/articles\/([^?]+)/) || [])[1];
  const page = await get('https://news.google.com/rss/articles/' + id);
  const sg = (page.text.match(/data-n-a-sg="([^"]+)"/) || [])[1];
  const ts = (page.text.match(/data-n-a-ts="([^"]+)"/) || [])[1];
  if (!sg || !ts) return null;
  const inner = JSON.stringify(['garturlreq', [['X', 'X', ['X', 'X'], null, null, 1, 1, 'CN:zh-Hans', null, 1, null, null, null, null, null, 0, 1], 'X', 'X', 1, [1, 1, 1], 1, 1, null, 0, 0, null, 0], id, Number(ts), sg]);
  const freq = JSON.stringify([[['Fbv4je', inner, null, 'generic']]]);
  const r = await fetch('https://news.google.com/_/DotsSplashUi/data/batchexecute', {
    method: 'POST', headers: { 'user-agent': UA['user-agent'], 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body: 'f.req=' + encodeURIComponent(freq), signal: AbortSignal.timeout(20000)
  });
  const t = await r.text();
  const m = t.match(/https?:\/\/(?!(?:news|www|accounts|policies|support)\.google)[^\\"\s]+/);
  return m ? m[0] : null;
}

const feeds = [
  'https://news.google.com/rss/search?q=CORE%20DAO%20%E5%B8%81&hl=zh-CN&gl=CN&ceid=CN:zh-Hans',
  'https://news.google.com/rss/search?q=CORE%E5%B8%81%20CoreDAO&hl=zh-CN&gl=CN&ceid=CN:zh-Hans'
];
for (const f of feeds) {
  const r = await get(f);
  console.log('FEED', r.status, 'len', r.text.length);
  const items = [...r.text.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(m => m[1]).slice(0, 4);
  for (const it of items) {
    const title = txt((it.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '');
    const link = ((it.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || '').trim();
    console.log('  T:', title.slice(0, 60));
    const real = link ? await decodeGN(link) : null;
    console.log('    url:', real);
    if (!real) continue;
    const a = await get(real, 20000);
    const ps = [...a.text.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map(m => txt(m[1])).filter(x => x.length > 60);
    console.log('    article', a.status, 'paras', ps.length, '|', (ps[0] || a.text.slice(0, 60)).slice(0, 70));
  }
}
