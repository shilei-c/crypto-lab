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
const BODY_PARAS = 10;
const TTL_DAYS = 45;       // 优先近 45 天
const MAX_DAYS = 120;      // 兜底上限

const CRYPTO_FEEDS = [
  ['https://cointelegraph.com/rss', 'Cointelegraph'],
  ['https://decrypt.co/feed', 'Decrypt'],
  ['https://www.theblock.co/rss.xml', 'The Block'],
  ['https://ambcrypto.com/feed/', 'AMBCrypto'],
  ['https://crypto.news/feed/', 'Crypto News']
];

const GOOGLE_QUERIES = [
  'https://news.google.com/rss/search?q=%22CoreDAO%22&hl=en-US&gl=US&ceid=US:en',
  'https://news.google.com/rss/search?q=%22CORE%22+token+crypto&hl=en-US&gl=US&ceid=US:en',
  'https://news.google.com/rss/search?q=%22Core+blockchain%22&hl=en-US&gl=US&ceid=US:en',
  'https://news.google.com/rss/search?q=COREDAO+when:14d&hl=en-US&gl=US&ceid=US:en',
  'https://news.google.com/rss/search?q=%22CORE%22+crypto+token+when:14d&hl=en-US&gl=US&ceid=US:en',
  'https://news.google.com/rss/search?q=%22Coredao_Org%22&hl=en-US&gl=US&ceid=US:en',
  'https://news.google.com/rss/search?q=%22CORE%22+bitcoin+staking+DAO&hl=en-US&gl=US&ceid=US:en',
  'https://news.google.com/rss/search?q=%22Core+DAO%22+when:30d&hl=en-US&gl=US&ceid=US:en',
  'https://news.google.com/rss/search?q=%22CORE%22+token+crypto+news+when:30d&hl=en-US&gl=US&ceid=US:en'
];

const BAD = /coreweave|core scientific|core inflation|hardcore|core\s*weave|corepower|corebridge|corestate|encore|score|apple core/i;
const STRICT = /core\s*dao|coredao|\$core|core\s*token|core\s*blockchain|core\s*chain/i;
const NOT_NEWS = /bitcoin\s*core\b|btc\s*core\b|core\s*wallet|bybit earn|earn (core|high apr)|high apr|airdrop guide|how to stake|staking guide|convert\b|\bto usd\b|price (today|live|prediction)|live price|calculator|how to buy|market ?cap|price chart|\bprice\b.*\busd\b|coin ?market|exchange rate|investments?,? portfolio|portfolio,? fundraising|blockworks intel|历史价格|今日价格|最新价格|行情|投资组合/i;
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
    .replace(/<[^>]*>/g, ' ')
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

/* Google News 包装链接 → 真实原文地址（garturlreq / batchexecute） */
async function resolveUrl(url) {
  if (!/news\.google\.com/.test(url)) return url;
  const id = (url.match(/articles\/([^?]+)/) || [])[1];
  if (!id) return null;
  const page = await get('https://news.google.com/rss/articles/' + id, 25000);
  if (!page) return null;
  const sg = (page.match(/data-n-a-sg="([^"]+)"/) || [])[1];
  const ts = (page.match(/data-n-a-ts="([^"]+)"/) || [])[1];
  if (!sg || !ts) return null;
  const inner = JSON.stringify(['garturlreq', [['X', 'X', ['X', 'X'], null, null, 1, 1, 'US:en', null, 1, null, null, null, null, null, 0, 1], 'X', 'X', 1, [1, 1, 1], 1, 1, null, 0, 0, null, 0], id, Number(ts), sg]);
  const freq = JSON.stringify([[['Fbv4je', inner, null, 'generic']]]);
  try {
    const r = await fetch('https://news.google.com/_/DotsSplashUi/data/batchexecute', {
      method: 'POST',
      headers: { 'user-agent': UA, 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: 'f.req=' + encodeURIComponent(freq),
      signal: AbortSignal.timeout(20000)
    });
    const t = await r.text();
    const m = t.match(/https?:\/\/(?!(?:news|www|accounts|policies|support|myaccount|tools)\.google\.com)[^\\"\s]+/);
    return m ? m[0] : null;
  } catch { return null; }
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
  [/核心\s*币/gi, 'CORE'],
  [/债券曲线|绑定曲线|联合曲线|粘合曲线|结合曲线/g, 'bonding curve'],
  [/迷因\s*币|迷因代币/g, 'meme 币'],
  [/去中心化交易所@/g, '去中心化交易所 @'],
  [/迷因发布平台/g, 'meme 发行平台']
];

function postFix(s) {
  let r = s;
  for (const [re, to] of TERMS) r = r.replace(re, to);
  return r.replace(/\s{2,}/g, ' ').replace(/\s+([，。！？；：])/g, '$1').trim();
}

const GTX_HOSTS = [
  'https://translate.googleapis.com',
  'https://translate.google.com'
];

async function gtxOne(text) {
  const q = encodeURIComponent(text);
  for (const host of GTX_HOSTS) {
    try {
      const r = await fetch(host + '/translate_a/single?client=gtx&sl=auto&tl=zh-CN&dt=t&q=' + q, {
        headers: { 'user-agent': UA, 'accept': '*/*' },
        signal: AbortSignal.timeout(12000)
      });
      if (!r.ok) { console.log('  gtx', r.status); continue; }
      const j = await r.json().catch(() => null);
      const out = ((j && j[0]) || []).map(x => (x && x[0]) || '').join('').trim();
      if (out) return out;
    } catch (e) { console.log('  gtx err', e && e.message); }
  }
  return null;
}

/* Bing 网页翻译（无需密钥）：先取 IG/token，再 POST */
let BING = { at: 0, ig: '', key: '', token: '' };
async function bingCtx(force) {
  if (!force && BING.ig && Date.now() - BING.at < 8 * 60 * 1000) return BING;
  try {
    const r = await fetch('https://www.bing.com/translator', {
      headers: { 'user-agent': UA, 'accept': 'text/html' },
      signal: AbortSignal.timeout(20000)
    });
    const html = await r.text();
    const ig = (html.match(/"IG":"([0-9A-F]+)"/) || html.match(/IG:"([0-9A-F]+)"/) || [])[1];
    const kt = html.match(/params_AbusePreventionHelper\s*=\s*\[?\s*(\d+)\s*,\s*"([^"]+)"\s*,\s*(\d+)/);
    if (ig && kt) {
      BING = { at: Date.now(), ig, key: kt[1], token: kt[2] };
      console.log('  bing ctx ok');
      return BING;
    }
    console.log('  bing ctx 解析失败 ig=' + !!ig + ' kt=' + !!kt);
  } catch (e) { console.log('  bing ctx err', e && e.message); }
  return null;
}

async function bingOne(text) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const ctx = await bingCtx(attempt > 0);
    if (!ctx) return null;
    try {
      const body = new URLSearchParams({
        fromLang: 'auto-detect', to: 'zh-Hans', text, token: ctx.token, key: ctx.key
      });
      const r = await fetch('https://www.bing.com/ttranslatev3?isVertical=1&IG=' + ctx.ig + '&IID=translator.5028', {
        method: 'POST',
        headers: { 'user-agent': UA, 'content-type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(15000)
      });
      const raw = await r.text();
      if (!r.ok) { console.log('  bing', r.status, raw.slice(0, 60)); continue; }
      const j = JSON.parse(raw);
      const out = j && j[0] && j[0].translations && j[0].translations[0] && j[0].translations[0].text;
      if (out) return out.trim();
      console.log('  bing 空', raw.slice(0, 80));
    } catch (e) { console.log('  bing err', e && e.message); }
  }
  return null;
}

/* MyMemory 兜底：单次 ≤480 字符 */
async function myMemoryPiece(text) {
  try {
    const url = 'https://api.mymemory.translated.net/get?q=' + encodeURIComponent(text.slice(0, 480))
      + '&langpair=en|zh-CN&de=crypto-lab@users.noreply.github.com';
    const r = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(15000) });
    const j = await r.json().catch(() => null);
    const out = j && j.responseData && j.responseData.translatedText;
    if (out && !/MYMEMORY WARNING|QUOTA|INVALID/i.test(out)) return out.trim();
    console.log('  mymemory', String(out || '').slice(0, 46));
  } catch (e) { console.log('  mymemory err', e && e.message); }
  return null;
}

async function myMemoryOne(text) {
  const parts = [];
  let buf = '';
  for (const piece of String(text).split(/(?<=[.!?。！？；;])\s*/)) {
    if ((buf + piece).length > 430 && buf) { parts.push(buf); buf = piece; } else buf += piece;
  }
  if (buf.trim()) parts.push(buf);
  const out = [];
  for (const p of parts) {
    const z = await myMemoryPiece(p);
    if (!z) return null;
    out.push(z);
    await sleep(200);
  }
  return out.join('');
}

const LIBRE = ['https://translate.terraprint.co', 'https://lt.vern.cc', 'https://libretranslate.de'];
async function libreOne(text) {
  for (const host of LIBRE) {
    try {
      const r = await fetch(host + '/translate', {
        method: 'POST',
        headers: { 'user-agent': UA, 'content-type': 'application/json' },
        body: JSON.stringify({ q: text, source: 'en', target: 'zh', format: 'text' }),
        signal: AbortSignal.timeout(12000)
      });
      if (!r.ok) { console.log('  libre', host.split('//')[1], r.status); continue; }
      const j = await r.json().catch(() => null);
      if (j && j.translatedText) return String(j.translatedText).trim();
    } catch (e) { console.log('  libre err', host.split('//')[1], e && e.message); }
  }
  return null;
}

async function engineOne(text) {
  const r = (await gtxOne(text)) || (await myMemoryOne(text)) || (await libreOne(text)) || (await bingOne(text));
  return r;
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
  const zh = (t.match(/[\u4e00-\u9fa5]/g) || []).length;
  if (zh / t.length > 0.3) return postFix(t); // 已经是中文
  const out = [];
  for (const c of chunks(t)) {
    const r = await engineOne(c);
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
  if (!paras.length && item.desc && item.desc.length >= 120) paras = [item.desc];
  if (paras.join('').length < 120) return [];   // 只拿到标题级摘要，宁可不收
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

const T0 = Date.now();
const overTime = () => Date.now() - T0 > 7 * 60 * 1000;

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
    if (list.length >= KEEP || overTime()) break;
    const titleZh = await translate(cleanTitle(it.title, it.source));
    if (!titleZh) { console.log('SKIP 标题翻译失败:', it.title.slice(0, 60)); continue; }

    const paras = await articleParagraphs(it);
    if (!paras.length) { console.log('SKIP 无正文:', it.title.slice(0, 60)); continue; }

    const bodyZh = [];
    let failed = false;
    for (const p of paras.slice(0, BODY_PARAS)) {
      if (overTime()) { failed = true; break; }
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
