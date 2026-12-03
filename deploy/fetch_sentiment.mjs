/* 抓取加密市场「恐慌贪婪指数」（alternative.me，免费无密钥）
   输出 data/sentiment.json：最新值 + 最近 30 日历史，供页面展示
   node deploy/fetch_sentiment.mjs [data/sentiment.json]
*/
import fs from 'node:fs';
import path from 'node:path';

const OUT = process.argv[2] || 'data/sentiment.json';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const ZH = {
  'Extreme Fear': '极度恐慌',
  'Fear': '恐慌',
  'Neutral': '中性',
  'Greed': '贪婪',
  'Extreme Greed': '极度贪婪'
};

async function get(url, timeout = 20000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeout);
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA }, signal: ac.signal });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
  finally { clearTimeout(t); }
}

async function main() {
  const j = await get('https://api.alternative.me/fng/?limit=30&format=json');
  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch { }

  if (!j || !Array.isArray(j.data) || !j.data.length) {
    if (prev) { console.log('FETCH_FAIL 保留上一版 value=' + prev.value); return; }
    console.log('NO_DATA');
    return;
  }

  const rows = j.data.map(d => ({
    v: Number(d.value),
    t: Number(d.timestamp),
    label: ZH[d.value_classification] || d.value_classification || ''
  })).filter(d => isFinite(d.v) && isFinite(d.t))
    .sort((a, b) => a.t - b.t);

  const last = rows[rows.length - 1];
  const out = {
    updatedAt: Math.floor(Date.now() / 1000),
    value: last.v,
    label: last.label,
    asOf: new Date(last.t * 1000).toISOString().slice(0, 10),
    history: rows.slice(-30).map(d => ({ t: d.t, v: d.v }))
  };

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out) + '\n');
  console.log('WROTE sentiment', out.value, out.label, '历史', out.history.length, '天 →', OUT);
}

main();
