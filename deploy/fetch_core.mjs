/* CORE 链上/官方数据采集：四个栏目各每天错峰更新一次
   1) burn       CORE 黑洞地址累计（链上：0x…dEaD + 零地址余额）
   2) btc        BTC 委托量（官方 btcPower 口径，按 1e8 折算 BTC）
   3) stake      质押池锁仓 CORE（ValidatorSet 0x…1000 合约余额，含未领奖励）
   4) validators 出块节点：活跃验证人数 / 候选节点数

   数据来源：
   - 官方质押 API：https://stake.coredao.org/api/staking/{candidate_statistics,round}
   - Core 主网 RPC（drpc）：eth_call getValidators()、eth_getBalance（支持历史区块，可回补 120 天）
   注意：btcPower 官方只给当前值，历史无法回溯，从首次采集开始逐日累积。

   node deploy/fetch_core.mjs [data/core_chain.json] [--backfill=120]
*/
import fs from 'node:fs';
import path from 'node:path';

const OUT = process.argv.slice(2).find(a => !a.startsWith('--')) || 'data/core_chain.json';
const BACKFILL = Number((process.argv.find(a => a.startsWith('--backfill=')) || '--backfill=120').split('=')[1]) || 120;

const RPCS = [
  'https://core.drpc.org',
  'https://rpc.coredao.org',
  'https://rpc.ankr.com/core'
];
const VALIDATOR_SET = '0x0000000000000000000000000000000000001000';
const DEAD = '0x000000000000000000000000000000000000dead';
const ZERO = '0x0000000000000000000000000000000000000000';
const SEL_GET_VALIDATORS = '0xb7ab4db5';
const BLOCKS_PER_DAY = 28800;             // Core 约 3 秒出块
const MODULES = ['burn', 'btc', 'stake', 'validators'];
const MAX_POINTS = 400;

const now = () => Math.floor(Date.now() / 1000);
const pad = n => String(n).padStart(2, '0');

/* ---------- RPC ---------- */
let rpcIdx = 0;
async function rpc(method, params, timeout = 20000) {
  let lastErr = null;
  for (let k = 0; k < RPCS.length; k++) {
    const url = RPCS[(rpcIdx + k) % RPCS.length];
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeout);
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: ac.signal
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      if (j.error) throw new Error(j.error.message || 'rpc error');
      rpcIdx = (rpcIdx + k) % RPCS.length;
      return j.result;
    } catch (e) {
      lastErr = e;
    } finally {
      clearTimeout(t);
    }
  }
  throw lastErr || new Error('rpc failed');
}

const bnHex = n => '0x' + Number(n).toString(16);
const addrHex = n => '0x' + Number(n).toString(16).padStart(40, '0');

async function blockAt(dayOffset) {
  const head = Number(await rpc('eth_blockNumber', []));
  let bn = head - Math.floor(dayOffset * BLOCKS_PER_DAY);
  if (bn < 1) bn = 1;
  // 粗调一次：用区块时间戳对齐到目标日 12:00（北京时间 20:00 附近即可，不作日界严格校验）
  for (let i = 0; i < 3; i++) {
    const b = await rpc('eth_getBlockByNumber', [bnHex(bn), false]);
    if (!b) break;
    const diff = Number(BigInt(b.timestamp)) - (now() - dayOffset * 86400);
    if (Math.abs(diff) < 1800) break;
    const step = Math.round(diff / 3);
    bn = Math.min(head - 1, Math.max(1, bn + step));
  }
  return bn;
}

async function readValidators(bn) {
  const r = await rpc('eth_call', [{ to: VALIDATOR_SET, data: SEL_GET_VALIDATORS }, bnHex(bn)]);
  if (!r || r.length < 130) return null;
  const body = r.slice(2);
  const off = Number(BigInt('0x' + body.slice(0, 64))) * 2;
  const len = Number(BigInt('0x' + body.slice(off, off + 64)));
  if (!Number.isFinite(len) || len > 500) return null;
  return len;
}

async function balanceOf(addr, bn) {
  const r = await rpc('eth_getBalance', [addr, bnHex(bn)]);
  return Number(BigInt(r)) / 1e18;
}

async function checkpoint(dayOffset) {
  const bn = await blockAt(dayOffset);
  const [nVal, stake, dead, zero] = await Promise.all([
    readValidators(bn).catch(() => null),
    balanceOf(VALIDATOR_SET, bn).catch(() => null),
    balanceOf(DEAD, bn).catch(() => null),
    balanceOf(ZERO, bn).catch(() => null)
  ]);
  return { bn, nVal, stake, burn: (dead || 0) + (zero || 0) };
}

/* ---------- 官方 API ---------- */
async function post(ep, body = {}) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 25000);
  try {
    const r = await fetch('https://stake.coredao.org/api/staking/' + ep, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://stake.coredao.org',
        referer: 'https://stake.coredao.org/',
        'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/124.0 Safari/537.36'
      },
      body: JSON.stringify(body),
      signal: ac.signal
    });
    if (!r.ok) return null;
    const j = await r.json();
    return j && j.code === '00000' ? j.data : null;
  } catch {
    return null;
  } finally { clearTimeout(t); }
}

/* ---------- 主流程 ---------- */
function dayStart(ts) {
  const d = new Date(ts * 1000);
  const utc8 = new Date(d.getTime() + 8 * 3600 * 1000);
  utc8.setUTCHours(0, 0, 0, 0);
  return Math.floor(utc8.getTime() / 1000) - 8 * 3600;
}

async function main() {
  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch { }

  const t0 = now();
  const hourCN = new Date((t0 + 8 * 3600) * 1000).getUTCHours();
  const mods = (prev && prev.modules) || {};
  const bootstrap = !prev || !MODULES.every(m => mods[m] && Array.isArray(mods[m].series) && mods[m].series.length);

  const due = {};
  MODULES.forEach((m, i) => {
    const last = mods[m] && mods[m].updatedAt ? mods[m].updatedAt : 0;
    const old = (t0 - last) >= 12 * 3600;   // 阈值 12h：每个栏目在自己的 6 小时时段里只跑一次
    // 错峰：每个栏目固定在自己的 4 小时时段内更新（0-3、3-7、…按北京时间整点分区）
    const slotOk = Math.floor(hourCN / 6) === i;
    due[m] = bootstrap || (old && slotOk) || (old && (t0 - last) > 30 * 3600);
  });
  if (!Object.values(due).some(Boolean)) {
    console.log('不到更新时点，跳过：', MODULES.map(m => m + '=' + (due[m] ? 'due' : 'no')).join(' '));
    return;
  }

  // 官方 API（btc / validators 需要）
  let stats = null, round = null;
  if (due.btc || due.validators) {
    stats = await post('candidate_statistics');
    round = await post('round');
    if (!stats) console.log('WARN 官方 candidate_statistics 取不到，保留上一版');
  }

  const today = dayStart(t0);
  const next = {
    updatedAt: t0,
    modules: JSON.parse(JSON.stringify(mods)),
    official: (prev && prev.official) || {}
  };
  MODULES.forEach(m => {
    if (!next.modules[m]) next.modules[m] = { series: [] };
    if (!Array.isArray(next.modules[m].series)) next.modules[m].series = [];
  });

  // 回补链上三项（burn / stake / validators）
  const needBackfill = bootstrap;
  const chain = { burn: [], stake: [], validators: [] };
  if (needBackfill) {
    console.log('回补 ' + BACKFILL + ' 天链上快照…');
    for (let d = BACKFILL; d >= 0; d--) {
      try {
        const cp = await checkpoint(d);
        const ts = dayStart(t0 - d * 86400);
        if (cp.burn != null) chain.burn.push([ts, +cp.burn.toFixed(4)]);
        if (cp.stake != null) chain.stake.push([ts, +cp.stake.toFixed(0)]);
        if (cp.nVal != null) chain.validators.push([ts, cp.nVal]);
      } catch (e) {
        console.log('  回补第 ' + d + ' 天失败：' + e.message);
      }
      if (d % 10 === 0) await new Promise(r => setTimeout(r, 120));
    }
  }

  const mergeSeries = (m, points) => {
    if (!points || !points.length) return;
    const map = new Map(next.modules[m].series.map(([t, v]) => [t, v]));
    points.forEach(([t, v]) => map.set(t, v));
    next.modules[m].series = [...map.entries()].sort((a, b) => a[0] - b[0]).slice(-MAX_POINTS);
  };

  if (needBackfill) {
    mergeSeries('burn', chain.burn);
    mergeSeries('stake', chain.stake);
    mergeSeries('validators', chain.validators);
  }

  // 当日快照（没回补时补今天这一根）
  const needChainToday = ['burn', 'stake', 'validators'].some(m => due[m]);
  if (needChainToday) {
    try {
      const cp = await checkpoint(0);
      if (due.burn && cp.burn != null) mergeSeries('burn', [[today, +cp.burn.toFixed(4)]]);
      if (due.stake && cp.stake != null) mergeSeries('stake', [[today, +cp.stake.toFixed(0)]]);
      if (due.validators && cp.nVal != null) mergeSeries('validators', [[today, cp.nVal]]);
      console.log('今日链上快照 bn=' + cp.bn + ' 验证人=' + cp.nVal + ' 锁仓=' + (cp.stake || 0).toFixed(0) + ' 黑洞=' + (cp.burn || 0).toFixed(2));
    } catch (e) {
      console.log('WARN 今日链上快照失败：' + e.message);
    }
  }

  // 官方口径
  if (stats) {
    const coinPower = Number(stats.totalCoinPower) / 1e18;
    const btcPower = Number(stats.totalBtcPower);
    const btc = btcPower / 1e8;    // 官方 btcPower 按 1e8 折算 BTC（8 位小数）
    next.official = {
      coinPower: +coinPower.toFixed(0),
      totalCandidate: stats.totalCandidate,
      activeCandidate: stats.activeCandidate,
      btcPower,
      btc: +btc.toFixed(4),
      roundTag: round ? round.roundTag : next.official.roundTag || null,
      at: t0
    };
    if (due.btc) mergeSeries('btc', [[today, +btc.toFixed(4)]]);
    if (due.validators && stats.activeCandidate) {
      // 官方活跃数作为当日校验值，优先于链上采样
      const ser = next.modules.validators.series;
      const hit = ser.find(p => p[0] === today);
      if (hit) hit[1] = stats.activeCandidate;
      else mergeSeries('validators', [[today, stats.activeCandidate]]);
      next.official.totalCandidate = stats.totalCandidate;
    }
  }

  MODULES.forEach(m => { if (due[m]) next.modules[m].updatedAt = t0; });
  if (!next.modules.btc.series.length && next.official.btc) {
    next.modules.btc.series.push([today, next.official.btc]);
    next.modules.btc.updatedAt = t0;
  }

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(next) + '\n');

  const brief = m => {
    const s = next.modules[m].series;
    const last = s[s.length - 1] || [];
    return m + '=' + (last[1] != null ? last[1] : 'n/a') + '(' + s.length + '点)';
  };
  console.log('WROTE ' + OUT + '  ' + MODULES.map(brief).join('  '));
  console.log('官方：有效质押 ' + (next.official.coinPower || 0).toLocaleString() + ' CORE · BTC 委托 ' + (next.official.btc || 0) + ' · 活跃 ' + (next.official.activeCandidate || '?') + '/' + (next.official.totalCandidate || '?') + ' · 轮次 ' + (next.official.roundTag || '?'));
  console.log('更新于 ' + new Date(t0 * 1000).toISOString() + '（北京 ' + pad(new Date((t0 + 8 * 3600) * 1000).getUTCHours()) + ':00 时段）');
}

main().catch(e => { console.error('FATAL', e); process.exit(1); });
