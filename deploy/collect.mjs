/* ===========================================================
   collect.mjs — 7×24 无人值守行情采集（GitHub Actions 运行）
   -----------------------------------------------------------
   做的事：
     1. 拉欧易全部现货 ticker（1 个请求），抽取 5 个币，写 data/snapshot.json
     2. 每次刷新 4H K 线：只取最近 300 根做增量合并，写 data/k/<SYM>.json
        首次或数据缺失时自动全量回补 12 个月（约 2200 根）
   运行环境：GitHub Actions（境外网络，可直连 www.okx.com）
   退出码：0 正常；1 失败（Action 会标红，便于发现问题）
   =========================================================== */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

const OKX = 'https://www.okx.com';
const SYMBOLS = [
  { sym: 'CORE', inst: 'CORE-USDT' },
  { sym: 'MERL', inst: 'MERL-USDT' },
  { sym: 'STX',  inst: 'STX-USDT'  },
  { sym: 'BABY', inst: 'BABY-USDT' },
  { sym: 'MMT',  inst: 'MMT-USDT'  }
];

const STEP = 4 * 3600 * 1000; // 4 小时一根
const TARGET = 2200;          // 12 个月 4H 约 2190 根，留点余量
const MAXKEEP = 2400;
const FULL = process.argv.includes('--full');

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function okxJson(path, tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(OKX + path, {
        headers: { accept: 'application/json', 'user-agent': 'okx-edge-collector/1.0' }
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      if (!j || j.code !== '0') throw new Error('OKX code ' + (j && j.code));
      return j;
    } catch (e) {
      lastErr = e;
      await sleep(400 * (i + 1));
    }
  }
  throw lastErr;
}

async function readJson(file, fallback = null) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return fallback; }
}

async function writeJson(file, obj) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(obj));
}

/* ---------------- 快照 ---------------- */
async function buildSnapshot() {
  const j = await okxJson('/api/v5/market/tickers?instType=SPOT');
  const idx = new Map((j.data || []).map(d => [d.instId, d]));
  const coins = {};
  for (const s of SYMBOLS) {
    const d = idx.get(s.inst);
    if (!d) continue;
    const last = parseFloat(d.last) || 0;
    const open = parseFloat(d.open24h) || 0;
    coins[s.sym] = {
      sym: s.sym,
      last,
      chg24: open ? (last / open - 1) * 100 : 0,
      high: parseFloat(d.high24h) || 0,
      low: parseFloat(d.low24h) || 0,
      vol: parseFloat(d.volCcy24h) || 0,
      at: Date.now()
    };
  }
  const n = Object.keys(coins).length;
  if (!n) throw new Error('快照为空：欧易未返回任何目标币种');
  return { ts: Date.now(), src: 'okx', covered: n, total: SYMBOLS.length, coins };
}

/* ---------------- K 线 ---------------- */
function parseRows(list) {
  return (list || []).map(r => [Number(r[0]), +r[1], +r[2], +r[3], +r[4], +r[5]]);
}

async function recentRows(inst, limit) {
  const j = await okxJson(`/api/v5/market/candles?instId=${inst}&bar=4H&limit=${limit}`);
  return parseRows(j.data);
}

async function olderRows(inst, afterTs, limit = 100) {
  const j = await okxJson(`/api/v5/market/history-candles?instId=${inst}&bar=4H&limit=${limit}&after=${afterTs}`);
  return parseRows(j.data);
}

function mergeRows(base, add) {
  const map = new Map();
  for (const r of base) map.set(r[0], r);
  for (const r of add) map.set(r[0], r);
  const rows = [...map.values()].sort((a, b) => a[0] - b[0]);
  return rows.length > MAXKEEP ? rows.slice(rows.length - MAXKEEP) : rows;
}

async function buildCandles(s) {
  const file = `data/k/${s.sym}.json`;
  const old = await readJson(file);
  let rows = (old && Array.isArray(old.rows)) ? old.rows : [];
  // 旧版文件是 1H（间隔约 1 小时）：直接丢弃按 4H 重建，避免混周期
  if (rows.length > 2 && (rows[rows.length - 1][0] - rows[0][0]) / (rows.length - 1) < 0.8 * STEP) rows = [];
  const lastTs = rows.length ? rows[rows.length - 1][0] : 0;
  const stale = !lastTs || (Date.now() - lastTs) > 6 * 3600 * 1000;
  const short = rows.length < TARGET * 0.98;

  if (FULL || stale || short) {
    // 第一步：先用「最近 300 根」把本地数据末端到当前时间的缺口填平。
    // 老逻辑直接从 now 往前翻页，但只要本地已有 TARGET 根，while 条件不成立，
    // 于是一次「临时断档」会把行情永久卡在断档那天（2026-12-03 就是这么卡住的）。
    try {
      const recent = await recentRows(s.inst, 300);
      if (recent.length) rows = mergeRows(rows, recent);
    } catch (e) {
      console.error(`  ${s.sym} 最近窗口抓取失败：${e.message}`);
    }

    // 第二步：长度还不够 12 个月时，再从最早一根继续向前翻页
    let cursor = rows.length ? Math.min(...rows.map(r => r[0])) : Date.now();
    let guard = 0;
    while (rows.length < TARGET && guard < 120) {
      const batch = await olderRows(s.inst, cursor - 1);
      if (!batch.length) break;
      const before = rows.length;
      rows = mergeRows(rows, batch);
      const oldest = Math.min(...batch.map(r => r[0]));
      if (oldest >= cursor || rows.length === before) break;
      cursor = oldest;
      guard++;
      await sleep(120);
    }

    // 第三步：中间仍有缺口（断档超过 300 根）时，用 before 向前补齐
    let fill = 0;
    while (fill < 60) {
      const last = rows[rows.length - 1][0];
      if (Date.now() - last < 2 * STEP) break;
      let batch;
      try {
        const j = await okxJson(`/api/v5/market/history-candles?instId=${s.inst}&bar=4H&limit=100&before=${last + 1}`);
        batch = parseRows(j.data);
      } catch (e) {
        console.error(`  ${s.sym} 缺口补抓失败：${e.message}`);
        break;
      }
      if (!batch.length) break;
      const before = rows.length;
      rows = mergeRows(rows, batch);
      if (rows.length === before) break;
      fill++;
      await sleep(120);
    }
  } else {
    rows = mergeRows(rows, await recentRows(s.inst, 300));
  }

  rows.sort((a, b) => a[0] - b[0]);
  const gapH = (Date.now() - rows[rows.length - 1][0]) / 3600000;
  if (gapH > 24) console.error(`  ${s.sym} 警告：最新一根仍落后 ${gapH.toFixed(1)} 小时`);
  await writeJson(file, { sym: s.sym, inst: s.inst, updated: Date.now(), rows });
  return rows.length;
}

/* ---------------- 主流程 ---------------- */
async function main() {
  const minute = new Date().getUTCMinutes();
  const doCandles = FULL || minute < 15 || process.env.FORCE_CANDLES === '1';

  const snap = await buildSnapshot();
  await writeJson('data/snapshot.json', snap);
  console.log(`snapshot ok: ${snap.covered}/${snap.total} 币, ts=${new Date(snap.ts).toISOString()}`);

  if (doCandles) {
    for (const s of SYMBOLS) {
      try {
        const n = await buildCandles(s);
        console.log(`candles ok: ${s.sym} ${n} 根`);
      } catch (e) {
        console.error(`candles fail: ${s.sym} ${e.message}`);
      }
    }
  } else {
    console.log('跳过 K 线（本小时已更新）');
  }
}

main().catch(e => {
  console.error('FATAL: ' + (e && e.stack || e));
  process.exit(1);
});
