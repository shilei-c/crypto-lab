/* 抓取 CORE（Core / CoreDAO）最新新闻：标题 + 正文，全部翻成中文，输出 data/news.json
   - 源：Core 官方博客 sitemap 增量 + 4 家加密媒体 RSS + Google News 检索
   - 正文：抓原文页面提取段落；抓不到则退回 RSS 摘要
   - 翻译：translate.googleapis.com 公开端点（无需密钥）
   - 只保留最新 5 条，旧闻不进文件（历史自动清除）
   用法：node deploy/fetch_news.mjs [data/news.json]
*/
import fs from 'node:fs';
import path from 'node:path';

const OUT = process.argv[2] || 'data/news.json';
const KEEP = 5;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const BODY_CHARS = 1600;   // 中文正文上限
const BODY_PARAS = 9;
const TTL_DAYS = 45;       // 优先近 45 天
const MAX_DAYS = 120;      // 兜底上限

const CRYPTO_FEEDS = [
  ['https://cointelegraph.com/rss', 'Cointelegraph'],
  ['https://decrypt.co/feed', 'Decrypt'],
  ['https://www.theblock.co/rss.xml', 'The Block'],
  ['https://ambcrypto.com/feed/', 'AMBCrypto']
];

const GOOGLE_QUERIES = [
  'https://news.google.com/rss/search?q=%22CoreDAO%22&hl=en-US&gl=US&ceid=US:en',
  'https://news.google.com/rss/search?q=%22CORE%22+token+crypto&hl=en-US&gl=US&ceid=US:en',
  'https://news.google.com/rss/search?q=%22Core+blockchain%22&hl=en-US&gl=US&ceid=US:en'
];

const BAD = /coreweave|core scientific|core inflation|hardcore|core\s*weave|corepower|corebridge|corestate|encore|score|apple core/i;
const STRICT = /core\s*dao|coredao|\$core|core\s*token|core\s*blockchain|core\s*chain/i;
const NOT_NEWS = /bitcoin\s*core\b|btc\s*core\b|core\s*wallet|bybit earn|earn (core|high apr)|high apr|airdrop guide|how to stake|staking guide|convert\b|\bto usd\b|price (today|live|prediction)|live price|calculator|how to buy|market ?cap|price chart|\bprice\b.*\busd\b|coin ?market|exchange rate|历史价格|今日价格|最新价格|行情/i;
const GOOD = /core\s*dao|coredao|\$core|\bcore\s*token\b|\bcore\b.*\b(btcfi|bitcoin|staking|blockchain|defi|mainnet)\b|\b(btcfi|bitcoin\s*staking)\b.*\bcore\b/i;

/* 正文噪音：订阅、cookie、版权、导流 */
const NOISE = /subscribe|newsletter|sign up|sign-up|follow us|download (the )?app|all rights reserved|cookie|share (this|on)|read more|appeared first on|advertisement|sponsored|disclaimer|terms of (use|service)|privacy policy|join (our|the) (telegram|discord)|©|作者|免责声明|订阅|扫码|点击查看|责任编辑/i;

async function get(url, timeout = 20000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeout);
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA, accept: '*/*' }, signal: ac.signal, redirect: 'follow' });
    if (!r.ok) return null;
    return await r.text();
  } catch { return null; }
  finally { clearTimeout(t); }
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function decode(s = '') {
  return String(s)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ').replace(/&#\d+;/g, ' ')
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
  const xml = await get('https://coredao.org/sitemap.xml');
  if (!xml) return { items: [], seen: null };
  const slugs = [...new Set((xml.match(/https:\/\/coredao\.org\/blog\/[a-z0-9-]+/gi) || []))]
    .filter(u => !/\/blog\/?$/.test(u));
  let seen = [];
  try { seen = JSON.parse(fs.readFileSync(seenPath, 'utf8')); } catch { seen = []; }
  const fresh = slugs.filter(s => !seen.includes(s));
  const items = [];
  for (const u of fresh.slice(0, 6)) {
    const html = await get(u);
    if (!html) continue;
    const m = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
    if (!m) continue;
    try {
      const a = JSON.parse(m[1]).props?.pageProps?.data?.attributes || {};
      if (!a.title) continue;
      const raw = String(a.Content || a.content || a.body || '');
      items.push({
        title: decode(String(a.title)), url: u, source: 'Core 官方博客',
        desc: decode(String(a.subtitle || a.excerpt || '')),
        html: raw, ts: Date.parse(a.date || '') || 0
      });
    } catch { /* ignore */ }
  }
  const newSeen = [...new Set([...seen, ...slugs])];
  return { items: seen.length ? items : [], seen: newSeen };
}

/* Google News 包装链接 → 真实原文地址 */
async function resolveUrl(url) {
  if (!/news\.google\.com/.test(url)) return url;
  const html = await get(url, 25000);
  if (!html) return null;
  const pick = (re) => { const m = html.match(re); return m ? m[1].replace(/\\\//g, '/') : ''; };
  const cand = pick(/data-n-au="([^"]+)"/)
    || pick(/"url":"(https?:\\\/\\\/[^"]+)"/)
    || pick(/href="(https?:\/\/(?!(?:news|www|accounts|policies|support|myaccount|tools)\.google\.com)[^"]+)"/);
  if (!cand || /google\.com/.test(cand)) return null;
  return cand;
}

/* 从 HTML 抽正文段落 */
function extractBody(html) {
  if (!html) return [];
  const clean = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<(nav|header|footer|aside|form|figure)[\s\S]*?<\/\1>/gi, ' ');
  const out = [];
  const seen = new Set();
  for (const m of clean.matchAll(/<(p|h2|h3)[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const t = decode(m[2]);
    if (t.length < 45 || NOISE.test(t)) continue;
    const k = t.slice(0, 60).toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
    if (out.join('').length > BODY_CHARS * 1.6) break;
  }
  return out;
}

/* ---------- 翻译 ---------- */
const TERMS = [
  [/核心\s*DAO/gi, 'Core DAO'],
  [/核心\s*区块链/gi, 'Core 区块链'],
  [/核心\s*链/gi, 'Core 链'],
  [/核心\s*代币/gi, 'CORE 代币'],
  [/核心\s*币/gi, 'CORE']
];

function postFix(s) {
  let r = s;
  for (const [re, to] of TERMS) r = r.replace(re, to);
  return r.replace(/\s{2,}/g, ' ').replace(/\s+([，。！？；：])/g, '$1').trim();
}

const GTX_HOSTS = [
  'https://translate.googleapis.com',
  'https://translate.google.com',
  'https://clients5.google.com'
];

async function gtx(text) {
  const q = encodeURIComponent(text);
  for (let i = 0; i < 3; i++) {
    for (const host of GTX_HOSTS) {
      const url = host + '/translate_a/single?client=gtx&sl=auto&tl=zh-CN&dt=t&q=' + q;
      try {
        const r = await fetch(url, {
          headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', 'accept': '*/*', 'accept-language': 'en-US,en;q=0.9' },
          signal: AbortSignal.timeout(15000)
        });
        const raw = await r.text();
        if (!r.ok) { console.log('  gtx', host.replace('https://', ''), r.status, raw.slice(0, 80).replace(/\s+/g, ' ')); continue; }
        let j = null;
        try { j = JSON.parse(raw); } catch { console.log('  gtx 非 JSON:', raw.slice(0, 80).replace(/\s+/g, ' ')); continue; }
        const seg = (j && j[0]) || [];
        const out = seg.map(x => (x && x[0]) || '').join('').trim();
        if (out) return out;
        console.log('  gtx 空结果:', raw.slice(0, 80));
      } catch (e) {
        console.log('  gtx err:', host.replace('https://', ''), e && e.message);
      }
    }
    await sleep(600 * (i + 1));
  }
  return null;
}

function chunks(text, size = 1200) {
  const parts = [];
  let buf = '';
  for (const piece of String(text).split(/(?<=[.!?。！？；;])\s*/)) {
    if (!piece) continue;
    if ((buf + piece).length > size && buf) { parts.push(buf); buf = piece; }
    else buf += piece;
  }
  if (buf.trim()) parts.push(buf);
  return parts.filter(p => p.trim());
}

async function translate(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  if (/[\u4e00-\u9fa5]/.test(t) && !/[a-zA-Z]{4,}/.test(t)) return postFix(t); // 已经是中文
  const out = [];
  for (const c of chunks(t)) {
    const r = await gtx(c);
    if (!r) return null;
    out.push(r);
    await sleep(250);
  }
  return postFix(out.join(''));
}

/* 真实页面拿正文；拿不到退回 RSS 摘要 */
async function articleParagraphs(item) {
  let html = item.html || '';
  if (!html) {
    const real = await resolveUrl(item.url);
    if (real) {
      item.url = real;
      html = (await get(real, 25000)) || '';
    }
  }
  let paras = extractBody(html);
  if (!paras.length && item.desc) paras = [item.desc];
  const keep = [];
  let len = 0;
  for (const p of paras) {
    if (keep.length >= BODY_PARAS) break;
    if (len + p.length > BODY_CHARS * 1.8 && keep.length >= 2) break;
    keep.push(p);
    len += p.length;
  }
  return keep;
}

// Google News 标题结尾会带 " - 媒体名"，与来源列重复，去掉
function cleanTitle(t, source) {
  let s = String(t).replace(/\s+/g, ' ').trim();
  const m = s.match(/\s+[-–—]\s+([^-–—]{2,40})$/);
  if (m && source && m[1].trim().toLowerCase() === String(source).trim().toLowerCase()) s = s.slice(0, m.index).trim();
  return s.slice(0, 160);
}

function norm(t) {
  return t.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ').trim().slice(0, 60);
}

async function main() {
  const now = Date.now();
  const seenPath = path.join(path.dirname(OUT), 'news_seen.json');
  const pool = [];

  const blog = await officialBlog(seenPath);
  pool.push(...blog.items);

  for (const [url, name] of CRYPTO_FEEDS) {
    const xml = await get(url);
    if (!xml) continue;
    pool.push(...parseRss(xml, name).filter(it => {
      const blob = it.title + ' ' + it.desc;
      if (BAD.test(blob)) return false;
      return GOOD.test(blob);
    }).slice(0, 4));
  }

  for (const url of GOOGLE_QUERIES) {
    const xml = await get(url, 25000);
    if (!xml) continue;
    pool.push(...parseRss(xml, 'Google News').filter(it => {
      const blob = it.title + ' ' + it.desc;
      if (BAD.test(blob) || NOT_NEWS.test(it.title)) return false;
      if (it.title.replace(/\s+/g, ' ').length < 18) return false;
      return STRICT.test(it.title) || STRICT.test(it.desc);
    }).slice(0, 8));
  }

  // 去重
  const map = new Map();
  for (const it of pool) {
    const k = norm(it.title);
    if (!k) continue;
    const prev = map.get(k);
    if (!prev || (it.ts || 0) > (prev.ts || 0)) map.set(k, it);
  }

  // 过滤 + 时间倒序 + 时间窗（旧闻滚掉）
  const day = 86400000;
  const all = [...map.values()]
    .filter(it => /coredao\.org/i.test(it.url) || ((STRICT.test(it.title) || STRICT.test(it.desc)) && !NOT_NEWS.test(it.title) && !BAD.test(it.title)))
    .filter(it => !it.ts || now - it.ts <= MAX_DAYS * day)
    .sort((a, b) => (b.ts || 0) - (a.ts || 0));

  const fresh = all.filter(it => !it.ts || now - it.ts <= TTL_DAYS * day);
  const candidates = (fresh.length >= KEEP ? fresh : [...fresh, ...all.filter(it => !fresh.includes(it))]).slice(0, 12);

  const list = [];
  for (const it of candidates) {
    if (list.length >= KEEP) break;
    const titleZh = await translate(cleanTitle(it.title, it.source));
    if (!titleZh) { console.log('SKIP 标题翻译失败:', it.title.slice(0, 60)); continue; }

    const paras = await articleParagraphs(it);
    if (!paras.length) { console.log('SKIP 无正文:', it.title.slice(0, 60)); continue; }

    const bodyZh = [];
    let failed = false;
    for (const p of paras.slice(0, BODY_PARAS)) {
      const z = await translate(p);
      if (!z) { failed = true; break; }
      if (z.length >= 12) bodyZh.push(z);
      if (bodyZh.join('').length >= BODY_CHARS) break;
    }
    if (failed || bodyZh.length === 0) { console.log('SKIP 正文翻译失败:', it.title.slice(0, 60)); continue; }

    list.push({
      title: titleZh,
      titleEn: cleanTitle(it.title, it.source),
      url: it.url,
      source: it.source || '网络',
      date: it.ts ? new Date(it.ts).toISOString().slice(0, 10) : '',
      body: bodyZh
    });
    console.log('OK', list.length, bodyZh.length + '段', titleZh.slice(0, 40));
    await sleep(300);
  }

  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch { }
  if (list.length < 3) {
    if (prev && (prev.items || []).length) { console.log('TOO_FEW(' + list.length + ') 保留上一版，共', prev.items.length, '条'); return; }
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
