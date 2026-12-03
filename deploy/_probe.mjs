const UA = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36' };
const urls = [
  ['bb-flash', 'https://api.theblockbeats.news/v1/open-api/open-flash?page=1&size=30&type=push'],
  ['bb-news', 'https://api.theblockbeats.news/v1/open-api/open-news?page=1&size=30&type=push'],
  ['jinse', 'https://api.jinse.cn/noah/v2/lives?limit=30&reading=false&source=web&flag=down&id=0&category=0'],
  ['panews', 'https://api.panewslab.com/webapi/newsflash/list?page=1&pageSize=30'],
  ['odaily', 'https://www.odaily.news/v1/open-api/open-news?page=1&size=30&type=push'],
  ['chaincatcher', 'https://api.chaincatcher.com/api/article/list?page=1&size=20']
];
for (const [name, u] of urls) {
  try {
    const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(20000) });
    const t = await r.text();
    const core = (t.match(/CORE/gi) || []).length;
    console.log('###', name, r.status, 'len', t.length, 'CORE命中', core);
    console.log('   ', t.slice(0, 180).replace(/\s+/g, ' '));
    if (core) {
      const i = t.toUpperCase().indexOf('CORE');
      console.log('    ...', t.slice(Math.max(0, i - 120), i + 160).replace(/\s+/g, ' '));
    }
  } catch (e) { console.log('###', name, 'ERR', e.message); }
}
