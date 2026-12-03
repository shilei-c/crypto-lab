const UA = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36' };
const get = async (u) => { try { const r = await fetch(u, { headers: UA, redirect: 'follow' }); return r.ok ? await r.text() : 'ERR' + r.status; } catch (e) { return 'ERR ' + e.message; } };
const txt = (h) => h.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();

const feeds = [
  'https://www.bing.com/news/search?q=%22Core+DAO%22&format=RSS&count=10',
  'https://www.bing.com/news/search?q=%22CORE%22+token+crypto&format=RSS&count=10'
];
for (const f of feeds) {
  const xml = await get(f);
  console.log('FEED', f.slice(30, 70), xml.slice(0, 40).replace(/\n/g, ' '));
  if (xml.startsWith('ERR')) continue;
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(m => m[1]).slice(0, 5);
  for (const it of items) {
    const t = txt((it.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '');
    const l = ((it.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || '').trim();
    const d = (it.match(/<pubDate>([\s\S]*?)<\/pubDate>/) || [])[1] || '';
    console.log('  ITEM', d.slice(0, 16), '|', t.slice(0, 60));
    console.log('     link', l.slice(0, 100));
    if (!l) continue;
    const h = await get(l);
    if (h.startsWith('ERR')) { console.log('     fetch', h.slice(0, 40)); continue; }
    const ps = [...h.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map(m => txt(m[1])).filter(x => x.length > 60);
    console.log('     paras', ps.length, 'first:', (ps[0] || '').slice(0, 90));
  }
}
