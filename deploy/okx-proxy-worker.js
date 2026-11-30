/**
 * 欧易行情代理 · Cloudflare Worker（免费版即可）
 * ------------------------------------------------------------------
 * 作用：把 https://www.okx.com/api/v5/... 的公共行情转发出来，并加上跨域头，
 *      让网页在中国大陆网络下也能走「欧易官方行情」而不是备线。
 *
 * 部署（约 3 分钟，全免费）：
 *   1. 打开 https://dash.cloudflare.com → Workers & Pages → Create → Worker
 *   2. 把本文件全部内容粘贴进去，保存并 Deploy
 *   3. 得到一个地址，形如 https://okx-proxy.你的账号.workers.dev
 *   4. 打开本项目的「设置 → 行情采集 → 数据源」，选「欧易代理」，
 *      代理地址填上一步的地址（结尾不要带斜杠）
 *
 * 说明：
 *   · 只转发 OKX 公共行情接口（/api/v5/market、/api/v5/public、/api/v5/system），
 *     不涉及任何账户、密钥、下单接口 —— 纯只读行情。
 *   · 免费额度：10 万次请求/天，本项目日常用量（5 币、30 秒一次快照）约 1.5 万次/天。
 *   · 如 workers.dev 在你的网络下不稳定，可在 Cloudflare 绑定自有域名。
 */

const OKX_HOST = 'https://www.okx.com';
const ALLOW_PREFIX = ['/api/v5/market', '/api/v5/public', '/api/v5/system'];

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400'
};

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS });
    }
    if (request.method !== 'GET') {
      return json({ code: '405', msg: 'only GET' }, 405);
    }
    if (url.pathname === '/' || url.pathname === '/health') {
      return json({ code: '0', msg: 'okx proxy alive', time: Date.now() }, 200);
    }
    if (!ALLOW_PREFIX.some((p) => url.pathname.startsWith(p))) {
      return json({ code: '403', msg: 'path not allowed' }, 403);
    }

    const target = OKX_HOST + url.pathname + url.search;
    const upstream = await fetch(target, {
      method: 'GET',
      headers: {
        // OKX 对部分 UA 会限流，用常规浏览器 UA 更稳
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125 Safari/537.36',
        Accept: 'application/json'
      },
      cf: { cacheTtl: 5, cacheEverything: true }
    });

    const body = await upstream.text();
    return new Response(body, {
      status: upstream.status,
      headers: {
        ...CORS,
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=5'
      }
    });
  }
};

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' }
  });
}
