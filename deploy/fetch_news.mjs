/* 抓取 CORE 最新动态：标题 + 正文 + 发布时间 + 作者 + 原文链接，全部翻成中文，输出 data/news.json
   - 主源 1：Core DAO 官方博客 https://coredao.org/api/news/get-news（自带标题/日期/分类/正文 markdown）
   - 主源 2：Core DAO 官方 X（@Coredao_Org）原帖
       · 配了 X_BEARER_TOKEN 就走官方 API（最稳，推荐）
       · 没配则试免授权的 syndication 时间线，被 429/403 拦时静默跳过，不影响其它源
   - 兜底：官方源凑不满时，用检索/媒体补足，保证卡片不空
   - 正文：官方博客用接口里的 markdown；其它源抓原文页面提取段落
   - 翻译：translate.googleapis.com 公开端点（无需密钥）
   - 只保留最新 5 条，旧闻不进文件（历史自动清除）
   用法：node deploy/fetch_news.mjs [data/news.json]
*/
const X_HANDLE = 'Coredao_Org';
const X_SOURCE = 'Core DAO 官方 X';
const BLOG_SOURCE = 'Core DAO 官方博客';
const BLOG_AUTHOR = 'Core DAO 官方博客';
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

/* 官方博客：coredao.org 自家接口，一次给齐标题/日期/分类/正文（markdown），不用逐页抓 */
async function officialBlog() {
  const raw = await get('https://coredao.org/api/news/get-news?pageSize=12&page=1', 25000);
  if (!raw) return [];
  let j = null;
  try { j = JSON.parse(raw); } catch { return []; }
  const rows = (j && j.data) || [];
  const items = [];
  for (const it of rows) {
    const a = (it && it.attributes) || {};
    if (!a.title || !a.name) continue;
    const paras = mdToParas(a.body || '');
    if (!paras.length) continue;
    items.push({
      title: decode(String(a.title)),
      url: 'https://coredao.org/blog/' + String(a.name),
      source: BLOG_SOURCE,
      author: BLOG_AUTHOR,
      topic: a.topic || '',
      ts: Date.parse(a.date || '') || 0,
      date: String(a.date || '').slice(0, 10),
      paras: paras,
      official: true
    });
  }
  return items;
}

/* markdown → 纯文本段落（保住顺序，去掉语法/图片/表格/太短的行） */
function mdToParas(md) {
  const text = String(md || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^\s*\|.*\|\s*$/gm, ' ')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/[*_`>]+/g, '')
    .replace(/\\([.\-()#*_[\]{}>~])/g, '$1');
  const out = [];
  let len = 0;
  for (const line of text.split(/\n+/)) {
    const t = decode(line);
    if (t.length < 40 || NOISE.test(t)) continue;
    out.push(t);
    len += t.length;
    if (len > BODY_CHARS * 2) break;
  }
  return out;
}

/* 官方 X 原帖：优先官方 API，其次免授权时间线，都被拦就返回空 */
async function officialX() {
  const out = [];
  const push = (t) => {
    const id = String(t.id || '');
    let text = decode(String(t.text || ''))
      .replace(/https:\/\/t\.co\/\S+/g, '')
      .replace(/\s+https:\/\/\S+$/g, '')
      .trim();
    if (!text || text.length < 12) return;
    const ts = Date.parse(t.created_at || '') || 0;
    const head = text.split(/\n/)[0].replace(/\s+/g, ' ').trim();
    out.push({
      title: head.length > 68 ? head.slice(0, 68) + '…' : head,
      url: id ? ('https://x.com/' + X_HANDLE + '/status/' + id) : ('https://x.com/' + X_HANDLE),
      source: X_SOURCE,
      author: '@' + X_HANDLE,
      ts: ts,
      date: ts ? new Date(ts).toISOString().slice(0, 10) : '',
      paras: [text],
      official: true
    });
  };

  const token = process.env.X_BEARER_TOKEN;
  if (token) {
    try {
      const hr = await fetch('https://api.x.com/2/users/by/username/' + X_HANDLE, {
        headers: { authorization: 'Bearer ' + token, 'user-agent': UA }, signal: AbortSignal.timeout(20000)
      });
      const hj = hr.ok ? await hr.json() : null;
      const uid = hj && hj.data && hj.data.id;
      if (uid) {
        const tr = await fetch('https://api.x.com/2/users/' + uid + '/tweets?max_results=10&tweet.fields=created_at,text&exclude=retweets,replies', {
          headers: { authorization: 'Bearer ' + token, 'user-agent': UA }, signal: AbortSignal.timeout(20000)
        });
        const tj = tr.ok ? await tr.json() : null;
        for (const t of ((tj && tj.data) || [])) push(t);
        if (out.length) return { items: out, how: 'api' };
      }
    } catch (e) { console.log('X API 失败：' + e.message); }
  }

  const X_URLS = [
    'https://syndication.twitter.com/srv/timeline-profile/screen-name/' + X_HANDLE,
    'https://syndication.twitter.com/srv/timeline-profile/screen-name/' + X_HANDLE + '?showReplies=false&lang=en'
  ];
  let html = null;
  for (let i = 0; i < 5 && !html; i++) {
    const body = await get(X_URLS[i % X_URLS.length], 25000);
    if (body && body.includes('__NEXT_DATA__')) html = body;
    else {
      console.log('X 通道第 ' + (i + 1) + ' 次未拿到，8 秒后换一个入口重试');
      if (i < 4) await sleep(8000);
    }
  }
  if (html && html.includes('__NEXT_DATA__')) {
    try {
      const m = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
      const j = JSON.parse(m[1]);
      const entries = (j && j.props && j.props.pageProps && j.props.pageProps.timeline && j.props.pageProps.timeline.entries) || [];
      for (const e of entries) {
        const tw = e && e.content && e.content.tweet;
        if (!tw) continue;
        push({ id: tw.id_str, text: tw.full_text || tw.text, created_at: tw.created_at });
      }
    } catch (e) { console.log('X 时间线解析失败：' + e.message); }
  } else {
    console.log('X 免授权通道不可用（多为 429 限流），本次跳过');
  }
  return { items: out, how: out.length ? 'syndication' : 'blocked' };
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
    let r = await engineOne(c);
    for (let k = 0; !r && k < 2; k++) { await sleep(3000 * (k + 1)); r = await engineOne(c); }  // 引擎偶发 429，退避重试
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
  const stat = { x: 0, xHow: '', blog: 0, media: 0 };

  // 1) 官方 X 原帖（配了 token 才稳；没配可能被限流）
  const xr = await officialX();
  stat.x = xr.items.length;
  stat.xHow = xr.how;
  pool.push(...xr.items);

  // 2) 官方博客
  const blog = await officialBlog();
  stat.blog = blog.length;
  pool.push(...blog);

  // 3) 官方源凑不满 5 条时，用检索/媒体补足，保证卡片不空
  if (pool.length < KEEP) {
    const media = [];
    for (const [url, name] of CRYPTO_FEEDS) {
      if (overTime()) break;
      const xml = await get(url);
      if (!xml) continue;
      media.push(...parseRss(xml, name).filter(it => {
        const blob = it.title + ' ' + it.desc;
        if (BAD.test(blob)) return false;
        return GOOD.test(blob);
      }).slice(0, 3));
    }
    for (const url of GOOGLE_QUERIES.slice(0, 5)) {
      if (overTime()) break;
      const xml = await get(url, 25000);
      if (!xml) continue;
      media.push(...parseRss(xml, 'Google News').filter(it => {
        const blob = it.title + ' ' + it.desc;
        if (BAD.test(blob) || NOT_NEWS.test(it.title)) return false;
        if (it.title.replace(/\s+/g, ' ').length < 18) return false;
        return STRICT.test(it.title) || STRICT.test(it.desc);
      }).slice(0, 4));
    }
    const seenUrl = new Set(pool.map(o => o.url));
    for (const it of media) {
      if (!seenUrl.has(it.url)) { pool.push(it); seenUrl.add(it.url); }
    }
    stat.media = pool.length - xr.items.length - blog.length;
  }

  // 去重（同一标题只留时间最新的）
  const map = new Map();
  for (const it of pool) {
    const k = norm(it.title) || it.url;
    if (!k) continue;
    const prev = map.get(k);
    if (!prev || (it.ts || 0) > (prev.ts || 0)) map.set(k, it);
  }

  // 按时间倒序；官方源时间相同时优先
  console.log('POOL', JSON.stringify(stat), '合并后', map.size, '条');
  const all = [...map.values()]
    .filter(it => (it.paras && it.paras.length) || it.html || it.desc || it.url)
    .filter(it => !it.ts || now - it.ts <= MAX_DAYS * 86400000)
    .sort((a, b) => (b.ts || 0) - (a.ts || 0) || (b.official ? 1 : 0) - (a.official ? 1 : 0));

  let candidates = all.slice(0, 12);
  // 官方博客至少占 1 条：博客更新慢，纯按时间排会被 X 全挤掉，这里把最新一篇博客插到第 5 位
  if (!candidates.slice(0, KEEP).some(it => it.source === BLOG_SOURCE)) {
    const b = all.find(it => it.source === BLOG_SOURCE);
    // 只在博客半年内有过更新时才保底，避免把一年前的旧文硬塞进「最新 5 条」
    if (b && b.ts && now - b.ts < 180 * 86400000) {
      candidates = [...candidates.slice(0, KEEP - 1), b, ...candidates.slice(KEEP - 1)];
    }
  }

  const list = [];
  for (const it of candidates) {
    if (list.length >= KEEP || overTime()) break;
    const titleZh = await translate(cleanTitle(it.title, it.source));
    if (!titleZh) { console.log('SKIP 标题翻译失败:', it.title.slice(0, 60)); continue; }

    const paras = it.paras && it.paras.length ? it.paras : await articleParagraphs(it);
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
      author: it.author || '',
      topic: it.topic || '',
      date: it.date || (it.ts ? new Date(it.ts).toISOString().slice(0, 10) : ''),
      publishedAt: it.ts ? new Date(it.ts).toISOString() : '',
      body: bodyZh
    });
    console.log('OK', list.length, (it.source || '') + (it.author ? '/' + it.author : ''), bodyZh.length + '段', titleZh.slice(0, 40));
    await sleep(300);
  }

  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch { }
  const hasX = list.some(it => it.source === X_SOURCE);
  const prevHasX = prev && (prev.items || []).some(it => it.source === X_SOURCE);
  const prevFresh = prev && (Date.now() / 1000 - (prev.updatedAt || 0)) < 36 * 3600;
  if (!hasX && prevHasX && prevFresh) {
    console.log('本次没拿到官方 X 原帖，保留上一版（含 X），避免卡片频繁抖动');
    return;
  }
  if (list.length < 3) {
    if (prev && (prev.items || []).length) { console.log('TOO_FEW(' + list.length + ') 保留上一版，共', prev.items.length, '条'); return; }
    console.log('NO_ITEMS');
    return;
  }
  const cnt = { 官方X: 0, 官方博客: 0, 媒体补充: 0 };
  for (const it of list) {
    if (it.source === X_SOURCE) cnt.官方X++;
    else if (it.source === BLOG_SOURCE) cnt.官方博客++;
    else cnt.媒体补充++;
  }
  const out = {
    updatedAt: Math.floor(Date.now() / 1000),
    sources: {
      官方X: cnt.官方X, 官方博客: cnt.官方博客, 媒体补充: cnt.媒体补充,
      候选X: stat.x, 候选博客: stat.blog, X通道: stat.xHow || '-'
    },
    items: list
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
  console.log('WROTE', list.length, '条 →', OUT);
  console.log('SOURCE MIX', JSON.stringify(out.sources));
  list.forEach((x, i) => console.log(` ${i + 1}. [${x.date}] ${x.source}${x.author ? ' / ' + x.author : ''} | ${x.title}`));
}

main();
