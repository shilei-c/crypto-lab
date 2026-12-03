/* 抓取 CORE（Core / CoreDAO）最新新闻，输出 site/data/news.json
   仅用公开 RSS 与官方站点，无需任何密钥；单轮失败不影响站点（页面会保留上一版）。
   node deploy/fetch_news.mjs
*/
import fs from 'node:fs';
import path from 'node:path';

const OUT = process.argv[2] || 'data/news.json';
const KEEP = 5;
const UA = 'Mozilla/5.0 (compatible; crypto-lab-news/1.0)';

const CRYPTO_FEEDS = [
  ['https://cointelegraph.com/rss', 'Cointelegraph'],
  ['https://decrypt.co/feed', 'Decrypt'],
  ['https://www.theblock.co/rss.xml', 'The Block'],
  ['https://cryptoslate.com/feed/', 'CryptoSlate']
];

const GOOGLE_QUERIES = [
  'https://news.google.com/rss/search?q=%22CoreDAO%22&hl=en-US&gl=US&ceid=US:en',
  'https://news.google.com/rss/search?q=%22CORE%22+token+crypto&hl=en-US&gl=US&ceid=US:en',
  'https://news.google.com/rss/search?q=%22Core+blockchain%22&hl=en-US&gl=US&ceid=US:en'
];

const BAD = /coreweave|core scientific|core inflation|hardcore|core inflation|core\s*weave|corepower|corebridge|corestate|encore|score|core asset|apple core/i;
// 非新闻类页面（行情页、换算器、项目库）一律排除
const STRICT = /core\s*dao|coredao|\$core|core\s*token|core\s*blockchain|core\s*chain/i;
const NOT_NEWS = /bitcoin\s*core\b|btc\s*core\b|core\s*wallet|bybit earn|earn (core|high apr)|high apr|airdrop guide|how to stake|staking guide|convert\b|\bto usd\b|price (today|live|prediction)|live price|calculator|how to buy|market ?cap|portfolio,? fundraising|investments?,? portfolio|price chart|\bprice\b.*\busd\b|coin ?market|exchange rate|历史价格|今日价格|最新价格|行情/i;
const GOOD = /core\s*dao|coredao|\$core|\bcore\s*token\b|\bcore\b.*\b(btcfi|bitcoin|staking|blockchain|defi|mainnet)\b|\b(btcfi|bitcoin\s*staking)\b.*\bcore\b/i;

async function get(url, timeout = 15000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeout);
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA, accept: '*/*' }, signal: ac.signal });
    if (!r.ok) return null;
    return await r.text();
  } catch { return null; }
  finally { clearTimeout(t); }
}

function decode(s = '') {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

function parseRss(xml, fallbackSource) {
  const items = [];
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  for (const b of blocks) {
    const title = decode((b.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '');
    let link = decode((b.match(/<link[^>]*>([\s\S]*?)<\/link>/i) || [])[1] || '');
    if (!link) { const m = b.match(/<link[^>]*href="([^"]+)"/i); if (m) link = m[1]; }
    const dateRaw = decode((b.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i) || [])[1]
      || (b.match(/<updated[^>]*>([\s\S]*?)<\/updated>/i) || [])[1] || '');
    const desc = decode((b.match(/<description[^>]*>([\s\S]*?)<\/description>/i) || [])[1] || '')
      || decode((b.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i) || [])[1] || '');
    let source = fallbackSource;
    const sm = b.match(/<source[^>]*>([\s\S]*?)<\/source>/i);
    if (sm) source = decode(sm[1]);
    const ts = dateRaw ? Date.parse(dateRaw) : NaN;
    if (!title || !link) continue;
    items.push({ title: title.replace(/\s+-\s+[^-]{2,40}$/, (m) => (fallbackSource === 'Google News' ? m : '')), url: link,
      source, desc, ts: isFinite(ts) ? ts : 0 });
  }
  return items;
}

/* 官方博客：sitemap 里新增的 /blog/ 链接才去抓详情，避免每天 199 次请求 */
async function officialBlog(seenPath) {
  const xml = await get('https://coredao.org/sitemap.xml', 20000);
  if (!xml) return { items: [], seen: null };
  const slugs = [...new Set((xml.match(/https:\/\/coredao\.org\/blog\/[a-z0-9-]+/gi) || []))]
    .filter(u => !/\/blog\/?$/.test(u));
  let seen = [];
  try { seen = JSON.parse(fs.readFileSync(seenPath, 'utf8')); } catch { seen = []; }
  const fresh = slugs.filter(s => !seen.includes(s));
  const items = [];
  for (const u of fresh.slice(0, 6)) {
    const html = await get(u, 20000);
    if (!html) continue;
    const m = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
    if (!m) continue;
    try {
      const d = JSON.parse(m[1]).props?.pageProps?.data;
      const a = d?.attributes || {};
      if (a.title) items.push({ title: decode(String(a.title)), url: u, source: 'Core 官方博客',
        desc: decode(String(a.subtitle || a.excerpt || '')), ts: Date.parse(a.date || '') || 0 });
    } catch { /* ignore */ }
  }
  // 首次运行（seen 为空）只记基线，避免一次性塞 199 条
  const newSeen = [...new Set([...seen, ...slugs])];
  return { items: seen.length ? items : [], seen: newSeen };
}

// Google News 标题结尾会带 " - 媒体名"，与来源列重复，去掉
function cleanTitle(t, source) {
  let s = String(t).replace(/\s+/g, ' ').trim();
  const m = s.match(/\s+[-–—]\s+([^-–—]{2,40})$/);
  if (m && source && m[1].trim().toLowerCase() === String(source).trim().toLowerCase()) s = s.slice(0, m.index).trim();
  return s.slice(0, 140);
}

function norm(t) {
  return t.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ').trim().slice(0, 60);
}

async function main() {
  let pool = [];
  const seenPath = path.join(path.dirname(OUT), 'news_seen.json');
  const blog = await officialBlog(seenPath);
  pool.push(...blog.items);

  for (const [url, name] of CRYPTO_FEEDS) {
    const xml = await get(url);
    if (!xml) continue;
    const items = parseRss(xml, name).filter(it => {
      const blob = it.title + ' ' + it.desc;
      if (BAD.test(blob)) return false;
      return GOOD.test(blob);
    }).slice(0, 3);
    pool.push(...items);
  }

  for (const url of GOOGLE_QUERIES) {
    const xml = await get(url, 20000);
    if (!xml) continue;
    const items = parseRss(xml, 'Google News').filter(it => {
      const blob = it.title + ' ' + it.desc;
      if (BAD.test(blob) || NOT_NEWS.test(it.title)) return false;
      if (it.title.replace(/\s+/g, ' ').length < 18) return false;
      return STRICT.test(it.title) || STRICT.test(it.desc);
    }).slice(0, 6);
    pool.push(...items);
  }

  // 去重 + 排序
  const map = new Map();
  for (const it of pool) {
    const k = norm(it.title);
    if (!k) continue;
    const prev = map.get(k);
    if (!prev || (it.ts || 0) > (prev.ts || 0)) map.set(k, it);
  }
  const list = [...map.values()]
    .filter(it => /coredao\.org/i.test(it.url) ? true : ((STRICT.test(it.title) || STRICT.test(it.desc)) && !NOT_NEWS.test(it.title) && !BAD.test(it.title)))
    .sort((a, b) => (b.ts || 0) - (a.ts || 0))
    .slice(0, KEEP)
    .map(it => ({
      title: cleanTitle(it.title, it.source),
      url: it.url,
      source: it.source || '网络',
      date: it.ts ? new Date(it.ts).toISOString().slice(0, 10) : ''
    }));

  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch { }
  if (list.length < 3) {
    if (prev) { console.log('TOO_FEW 保留上一版，共', prev.items.length, '条'); return; }
    console.log('NO_ITEMS');
    return;
  }
  const out = { updatedAt: Math.floor(Date.now() / 1000), items: list };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
  if (blog.seen) fs.writeFileSync(seenPath, JSON.stringify(blog.seen) + '\n');
  console.log('WROTE', list.length, '条 →', OUT);
  list.forEach((x, i) => console.log(` ${i + 1}. [${x.date}] ${x.source} | ${x.title}`));
}

main();
