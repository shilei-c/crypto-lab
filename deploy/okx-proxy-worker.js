/* ===========================================================
   okx-edge-worker.js — 欧易行情 7×24 边缘采集 + 代理
   -----------------------------------------------------------
   路由：
     GET /api/v5/market|public|system/*   欧易官方接口透明代理（带 CORS）
     GET /snap  (别名 /edge/quotes)       KV 里的最新行情快照（5 币）
     GET /candles?symbol=STX              最近 300 根 1H K 线（OKX 官方）
     GET /status                          采集状态（时间、覆盖、年龄）
     GET /health                          存活探测
     GET /refresh?key=...                 手动触发一次采集（可选 KEY 保护）

   定时（wrangler.toml / Cron Triggers）：
     每 5 分钟   拉一次欧易全部现货 ticker → 写 KV（约 288 次/天，远低于免费额度）
     每小时第 0 分  额外刷新 5 币最近 300 根 1H K 线

   免费额度参考（Workers Free）：
     请求 10 万/天、KV 读 10 万/天、KV 写 1000/天、子请求 50/次
     本实现每次 cron 仅 1~6 个子请求，写入 1~6 次/次，日写量约 300~450 次，安全
   =========================================================== */

const OKX = 'https://www.okx.com';

const SYMBOLS = [
  { sym: 'CORE', inst: 'CORE-USDT' },
  { sym: 'MERL', inst: 'MERL-USDT' },
  { sym: 'STX',  inst: 'STX-USDT'  },
  { sym: 'BABY', inst: 'BABY-USDT' },
  { sym: 'MMT',  inst: 'MMT-USDT'  }
];

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, OPTIONS',
  'access-control-allow-headers': '*',
  'access-control-max-age': '86400'
};

function json(obj, status = 200, extra = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: Object.assign({
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store'
    }, CORS, extra)
  });
}

function num(v) {
  const n = parseFloat(v);
  return isFinite(n) ? n : 0;
}

async function okxGet(path, ttl = 5) {
  const r = await fetch(OKX + path, {
    headers: { accept: 'application/json' },
    cf: { cacheTtl: ttl, cacheEverything: true }
  });
  if (!r.ok) throw new Error('OKX HTTP ' + r.status);
  const j = await r.json();
  if (!j || j.code !== '0') throw new Error('OKX code ' + (j && j.code));
  return j;
}

/* ---------------- 行情快照 ---------------- */
async function buildSnapshot() {
  const j = await okxGet('/api/v5/market/tickers?instType=SPOT', 5);
  const idx = {};
  (j.data || []).forEach(d => { idx[d.instId] = d; });

  const coins = {};
  let hit = 0;
  for (const s of SYMBOLS) {
    const d = idx[s.inst];
    if (!d) continue;
    const last = num(d.last);
    const open = num(d.open24h);
    coins[s.sym] = {
      sym: s.sym,
      last,
      chg24: open ? (last / open - 1) * 100 : 0,
      high: num(d.high24h),
      low: num(d.low24h),
      vol: num(d.volCcy24h),
      at: Date.now()
    };
    hit++;
  }
  if (!hit) throw new Error('no symbol matched');
  return { ts: Date.now(), src: 'okx', coins, covered: hit, total: SYMBOLS.length };
}

async function refreshCandles(env) {
  const out = {};
  for (const s of SYMBOLS) {
    try {
      const j = await okxGet(`/api/v5/market/candles?instId=${s.inst}&bar=1H&limit=300`, 60);
      const rows = (j.data || [])
        .map(r => [Number(r[0]), num(r[1]), num(r[2]), num(r[3]), num(r[4]), num(r[5])])
        .sort((a, b) => a[0] - b[0]);
      if (rows.length) {
        await env.KV.put('c:' + s.sym, JSON.stringify({ ts: Date.now(), rows }), { expirationTtl: 86400 });
        out[s.sym] = rows.length;
      }
    } catch (e) {
      out[s.sym] = 'err:' + e.message;
    }
  }
  return out;
}

async function refreshAll(env, withCandles) {
  const res = { at: new Date().toISOString(), snap: null, candles: null };
  try {
    const snap = await buildSnapshot();
    await env.KV.put('snap', JSON.stringify(snap), { expirationTtl: 86400 });
    res.snap = snap.covered + '/' + snap.total;
  } catch (e) {
    res.snap = 'err:' + e.message;
  }
  if (withCandles) {
    try { res.candles = await refreshCandles(env); }
    catch (e) { res.candles = 'err:' + e.message; }
  }
  try { await env.KV.put('meta', JSON.stringify(res), { expirationTtl: 86400 }); } catch (e) {}
  return res;
}

/* ---------------- HTTP ---------------- */
async function handleApi(request, url) {
  const path = url.pathname + (url.search || '');
  const allow = /^\/api\/v5\/(market|public|system)\//.test(url.pathname);
  if (!allow) return json({ code: '403', msg: 'path not allowed' }, 403);
  try {
    const r = await fetch(OKX + path, {
      headers: { accept: 'application/json' },
      cf: { cacheTtl: 3, cacheEverything: true }
    });
    const body = await r.text();
    return new Response(body, {
      status: r.status,
      headers: Object.assign({
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store'
      }, CORS)
    });
  } catch (e) {
    return json({ code: '502', msg: 'upstream error: ' + e.message }, 502);
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const p = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS });
    }
    if (request.method !== 'GET') {
      return json({ ok: false, msg: 'method not allowed' }, 405);
    }

    if (p.startsWith('/api/v5/')) return handleApi(request, url);

    if (p === '/health' || p === '/') {
      return json({ ok: true, service: 'okx-edge', now: new Date().toISOString() });
    }

    if (p === '/snap' || p === '/edge/quotes' || p === '/quotes') {
      const raw = await env.KV.get('snap');
      if (!raw) {
        const fresh = await buildSnapshot().catch(e => null);
        if (!fresh) return json({ ok: false, msg: 'no snapshot yet' }, 503);
        ctx.waitUntil(env.KV.put('snap', JSON.stringify(fresh), { expirationTtl: 86400 }));
        return json({ ok: true, age: 0, data: fresh }, 200, { 'cache-control': 'public, max-age=20' });
      }
      const data = JSON.parse(raw);
      const age = Math.round((Date.now() - data.ts) / 1000);
      return json({ ok: true, age, data }, 200, { 'cache-control': 'public, max-age=20' });
    }

    if (p === '/candles') {
      const sym = (url.searchParams.get('symbol') || '').toUpperCase();
      if (!SYMBOLS.some(s => s.sym === sym)) {
        return json({ ok: false, msg: 'unknown symbol' }, 400);
      }
      const raw = await env.KV.get('c:' + sym);
      if (!raw) return json({ ok: false, msg: 'no candles yet', symbol: sym }, 404);
      const data = JSON.parse(raw);
      return json({ ok: true, symbol: sym, ts: data.ts, rows: data.rows }, 200, {
        'cache-control': 'public, max-age=300'
      });
    }

    if (p === '/status') {
      const [snap, meta] = await Promise.all([
        env.KV.get('snap', { cacheTtl: 20 }),
        env.KV.get('meta', { cacheTtl: 20 })
      ]);
      const s = snap ? JSON.parse(snap) : null;
      return json({
        ok: true,
        now: new Date().toISOString(),
        snapshot: s ? {
          ts: s.ts,
          age: Math.round((Date.now() - s.ts) / 1000),
          covered: s.covered,
          coins: Object.keys(s.coins || {})
        } : null,
        lastRun: meta ? JSON.parse(meta) : null
      });
    }

    if (p === '/refresh') {
      const need = env.REFRESH_KEY;
      if (need && url.searchParams.get('key') !== need) {
        return json({ ok: false, msg: 'forbidden' }, 403);
      }
      const r = await refreshAll(env, url.searchParams.get('candles') === '1');
      return json({ ok: true, result: r });
    }

    return json({ ok: false, msg: 'not found', path: p }, 404);
  },

  async scheduled(event, env, ctx) {
    const minute = new Date(event.scheduledTime).getUTCMinutes();
    ctx.waitUntil(refreshAll(env, minute === 0));
  }
};
