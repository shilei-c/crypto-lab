/**
 * gh-heartbeat —— GitHub Actions 定时心跳
 *
 * 作用：GitHub 自带的 schedule cron 对新仓库经常不按时触发（本仓库实测 0 次命中），
 * 这里用 Cloudflare Worker 的 cron 每 15 分钟反向调用一次 GitHub 的
 * workflow_dispatch，把「无人值守采集」真正跑起来。
 *
 * 路由：
 *   GET /                 → 说明
 *   GET /run?key=xxx      → 立即触发一次采集（需与 HEARTBEAT_KEY 一致）
 *   GET /status           → 最近几次运行状态（只读）
 *   cron 触发             → 自动 dispatch，结果在 wrangler tail 里可见
 *
 * 需要的绑定：
 *   GITHUB_TOKEN（secret）   fine-grained 或 classic，至少含 Actions: write
 *   HEARTBEAT_KEY（secret）  /run 的口令
 */

const OWNER = 'shilei-c';
const REPO = 'crypto-lab';
const WORKFLOW = 'collect.yml';
const API = 'https://api.github.com';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj, null, 2), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...CORS },
  });
}

function ghHeaders(env) {
  return {
    authorization: `Bearer ${env.GITHUB_TOKEN}`,
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'user-agent': 'gh-heartbeat-worker',
    'content-type': 'application/json',
  };
}

async function dispatch(env, source) {
  const started = new Date().toISOString();
  try {
    const res = await fetch(
      `${API}/repos/${OWNER}/${REPO}/actions/workflows/${WORKFLOW}/dispatches`,
      {
        method: 'POST',
        headers: ghHeaders(env),
        body: JSON.stringify({ ref: 'main' }),
      }
    );
    const text = res.status === 204 ? '' : (await res.text()).slice(0, 400);
    console.log(`dispatch ${source} -> ${res.status} ${text}`);
    return { ok: res.status === 204, status: res.status, source, started, detail: text || 'triggered' };
  } catch (e) {
    console.log(`dispatch ${source} failed: ${e.message}`);
    return { ok: false, status: 0, source, started, detail: String(e && e.message) };
  }
}

async function recentRuns(env, limit = 3) {
  const res = await fetch(
    `${API}/repos/${OWNER}/${REPO}/actions/workflows/${WORKFLOW}/runs?per_page=${limit}`,
    { headers: ghHeaders(env) }
  );
  if (!res.ok) return { ok: false, status: res.status, runs: [] };
  const data = await res.json();
  return {
    ok: true,
    runs: (data.workflow_runs || []).map((r) => ({
      event: r.event,
      status: r.status,
      conclusion: r.conclusion,
      created_at: r.created_at,
      url: r.html_url,
    })),
  };
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(dispatch(env, 'cron'));
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });

    if (url.pathname === '/run') {
      if (!env.HEARTBEAT_KEY || url.searchParams.get('key') !== env.HEARTBEAT_KEY) {
        return json({ ok: false, error: 'bad key' }, 401);
      }
      return json(await dispatch(env, 'manual'));
    }

    if (url.pathname === '/status') {
      return json(await recentRuns(env));
    }

    return json({
      ok: true,
      service: 'gh-heartbeat',
      target: `${OWNER}/${REPO} · ${WORKFLOW}`,
      routes: ['/run?key=…', '/status'],
      now: new Date().toISOString(),
    });
  },
};
