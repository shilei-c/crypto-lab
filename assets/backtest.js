/* ===========================================================
   backtest.js — 规则回测引擎
   · 只做多、全现金/全仓之间按目标仓位调仓
   · 信号在收盘确认，下一根开盘成交（无未来函数）
   · 计手续费 + 滑点
   · 输出权益曲线、交易明细、区间指标与综合评分
   =========================================================== */
(function (global) {
  'use strict';

  var HOUR = 3600 * 1000;
  var DAY = 24 * HOUR;

  /* ================= 指标库 ================= */
  function sma(src, p) {
    var out = new Array(src.length).fill(null), sum = 0;
    for (var i = 0; i < src.length; i++) {
      sum += src[i];
      if (i >= p) sum -= src[i - p];
      if (i >= p - 1) out[i] = sum / p;
    }
    return out;
  }

  function ema(src, p) {
    var out = new Array(src.length).fill(null);
    var k = 2 / (p + 1), prev = null;
    for (var i = 0; i < src.length; i++) {
      if (prev === null) { prev = src[i]; }
      else { prev = src[i] * k + prev * (1 - k); }
      if (i >= p - 1) out[i] = prev;
    }
    return out;
  }

  function rsi(closes, p) {
    var out = new Array(closes.length).fill(null);
    var gain = 0, loss = 0;
    for (var i = 1; i < closes.length; i++) {
      var ch = closes[i] - closes[i - 1];
      var up = ch > 0 ? ch : 0, dn = ch < 0 ? -ch : 0;
      if (i <= p) {
        gain += up; loss += dn;
        if (i === p) {
          gain /= p; loss /= p;
          out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
        }
      } else {
        gain = (gain * (p - 1) + up) / p;
        loss = (loss * (p - 1) + dn) / p;
        out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
      }
    }
    return out;
  }

  function atrCalc(candles, p) {
    var out = new Array(candles.length).fill(null);
    var trs = [];
    for (var i = 1; i < candles.length; i++) {
      var c = candles[i], prev = candles[i - 1];
      var tr = Math.max(c.h - c.l, Math.abs(c.h - prev.c), Math.abs(c.l - prev.c));
      trs.push(tr);
      if (trs.length >= p) {
        var s = 0;
        for (var j = trs.length - p; j < trs.length; j++) s += trs[j];
        out[i] = s / p;
      }
    }
    return out;
  }

  function boll(closes, p, k) {
    var mid = sma(closes, p);
    var up = new Array(closes.length).fill(null);
    var dn = new Array(closes.length).fill(null);
    for (var i = p - 1; i < closes.length; i++) {
      var s = 0;
      for (var j = i - p + 1; j <= i; j++) s += Math.pow(closes[j] - mid[i], 2);
      var sd = Math.sqrt(s / p);
      up[i] = mid[i] + k * sd;
      dn[i] = mid[i] - k * sd;
    }
    return { mid: mid, up: up, dn: dn };
  }

  function macdCalc(closes, f, s, sig) {
    var ef = ema(closes, f), es = ema(closes, s);
    var dif = closes.map(function (_, i) {
      return (ef[i] !== null && es[i] !== null) ? ef[i] - es[i] : null;
    });
    var firstIdx = dif.findIndex(function (x) { return x !== null; });
    var dea = new Array(closes.length).fill(null);
    var kk = 2 / (sig + 1), prev = null, cnt = 0;
    for (var i = firstIdx; i < closes.length; i++) {
      if (i < 0) continue;
      var v = dif[i];
      if (v === null) continue;
      prev = prev === null ? v : v * kk + prev * (1 - kk);
      cnt++;
      if (cnt >= sig) dea[i] = prev;
    }
    return { dif: dif, dea: dea };
  }

  function rollingExtreme(candles, p, isMax) {
    var out = new Array(candles.length).fill(null);
    for (var i = p; i < candles.length; i++) {
      var v = isMax ? -Infinity : Infinity;
      for (var j = i - p; j < i; j++) {
        v = isMax ? Math.max(v, candles[j].h) : Math.min(v, candles[j].l);
      }
      out[i] = v;
    }
    return out;
  }

  /* ================= 规则定义 =================
     每个规则返回 weights[]：第 i 根 K 线的目标仓位（0~1），
     在第 i+1 根开盘执行。                                  */

  function wBH(candles) {
    return candles.map(function () { return 1; });
  }

  function wEMA(f, s) {
    return function (candles) {
      var closes = candles.map(function (c) { return c.c; });
      var ef = ema(closes, f), es = ema(closes, s);
      return closes.map(function (_, i) {
        if (ef[i] === null || es[i] === null) return 0;
        return ef[i] > es[i] ? 1 : 0;
      });
    };
  }

  function wRSI(low, high) {
    return function (candles) {
      var closes = candles.map(function (c) { return c.c; });
      var r = rsi(closes, 14);
      var w = new Array(candles.length).fill(0), pos = 0;
      for (var i = 0; i < candles.length; i++) {
        if (r[i] !== null) {
          if (r[i] < low) pos = 1;
          else if (r[i] > high) pos = 0;
        }
        w[i] = pos;
      }
      return w;
    };
  }

  function wBoll(p, k) {
    return function (candles) {
      var closes = candles.map(function (c) { return c.c; });
      var b = boll(closes, p, k);
      var w = new Array(candles.length).fill(0), pos = 0;
      for (var i = 0; i < candles.length; i++) {
        if (b.dn[i] !== null) {
          if (closes[i] <= b.dn[i]) pos = 1;
          else if (closes[i] >= b.mid[i]) pos = 0;
        }
        w[i] = pos;
      }
      return w;
    };
  }

  function wDonch(entry, exit) {
    return function (candles) {
      var hi = rollingExtreme(candles, entry, true);
      var lo = rollingExtreme(candles, exit, false);
      var w = new Array(candles.length).fill(0), pos = 0;
      for (var i = 0; i < candles.length; i++) {
        if (hi[i] !== null && candles[i].c > hi[i]) pos = 1;
        else if (lo[i] !== null && candles[i].c < lo[i]) pos = 0;
        w[i] = pos;
      }
      return w;
    };
  }

  function wMACD(f, s, sig) {
    return function (candles) {
      var closes = candles.map(function (c) { return c.c; });
      var m = macdCalc(closes, f, s, sig);
      return closes.map(function (_, i) {
        if (m.dif[i] === null || m.dea[i] === null) return 0;
        return m.dif[i] > m.dea[i] ? 1 : 0;
      });
    };
  }

  // 左侧阶梯补仓：首笔 1/3，每跌 step 加 1/3，最多 3 笔；平均成本 +tp 全平后重新开始
  function wLadder(step, tp) {
    return function (candles) {
      var w = new Array(candles.length).fill(0);
      var units = 0, avgCost = 0, lastBuy = 0, costSum = 0;
      for (var i = 1; i < candles.length; i++) {
        var px = candles[i].c;
        if (units === 0) {
          units = 1; avgCost = px; lastBuy = px; costSum = px;
        } else if (units < 3 && px <= lastBuy * (1 - step)) {
          units += 1; costSum += px; avgCost = costSum / units; lastBuy = px;
        } else if (px >= avgCost * (1 + tp)) {
          units = 0; avgCost = 0; costSum = 0; lastBuy = 0;
        }
        w[i] = units / 3;
      }
      return w;
    };
  }

  // 缩量筑底吸筹：成交量枯竭 + 价格站上均线附近 → 建仓；放量滞涨或达标止盈 → 离场
  function wDryUp(volRatio, tp) {
    return function (candles) {
      var closes = candles.map(function (c) { return c.c; });
      var vols = candles.map(function (c) { return c.v || 0; });
      var v5 = sma(vols, 5), v20 = sma(vols, 20);
      var e20 = ema(closes, 20), e50 = ema(closes, 50);
      var r = rsi(closes, 14);
      var w = new Array(candles.length).fill(0);
      var pos = 0, entry = 0;
      for (var i = 20; i < candles.length; i++) {
        if (!v5[i] || !v20[i] || !e20[i] || !e50[i] || r[i] === null) { w[i] = pos; continue; }
        var ratio = v5[i] / v20[i];
        if (pos === 0) {
          var calm = ratio < volRatio;
          var above = closes[i] > e20[i] * 0.96;
          var notOverbought = r[i] < 58;
          if (calm && above && notOverbought) { pos = 1; entry = closes[i]; }
        } else {
          var tookProfit = closes[i] >= entry * (1 + tp);
          var blowOff = ratio > 2.0 && closes[i] < candles[i].o;
          var brokeTrend = closes[i] < e50[i] * 0.97;
          if (tookProfit || blowOff || brokeTrend) pos = 0;
        }
        w[i] = pos;
      }
      return w;
    };
  }

  // ATR 均值网格：价格偏离 EMA100 多少个 ATR，对应不同仓位
  function wGrid(k) {
    return function (candles) {
      var closes = candles.map(function (c) { return c.c; });
      var base = ema(closes, 100);
      var atr = atrCalc(candles, 14);
      return closes.map(function (px, i) {
        if (!base[i] || !atr[i]) return 0;
        var dev = (px - base[i]) / (k * atr[i]);
        var w = 0.5 - dev * 0.25;
        return Math.max(0, Math.min(1, w));
      });
    };
  }

  // 趋势跟随 + ATR 移动止损
  function wTrend(len, mult) {
    return function (candles) {
      var closes = candles.map(function (c) { return c.c; });
      var base = ema(closes, len);
      var atr = atrCalc(candles, 14);
      var w = new Array(candles.length).fill(0);
      var pos = 0, high = 0;
      for (var i = 0; i < candles.length; i++) {
        if (!base[i] || !atr[i]) { w[i] = pos; continue; }
        if (pos === 0) {
          if (closes[i] > base[i]) { pos = 1; high = closes[i]; }
        } else {
          high = Math.max(high, closes[i]);
          if (closes[i] < high - mult * atr[i] || closes[i] < base[i] * 0.97) pos = 0;
        }
        w[i] = pos;
      }
      return w;
    };
  }


  /* 攻守兼备（与参考站 core-sim-lab 同一套逻辑）：
     EMA8/21 金叉（RSI14<82）满仓入场；持仓期间再出金叉且浮盈>1% 则加仓，最多 2 次；
     离场：死叉 / RSI14>84 / 收盘跌破 均价−2.2ATR / 收盘自持仓最高价回撤 12%；
     任一卖出后冷却 16 根 4H（约 2.7 天）不再入场。 */
  function wGuard(f, s, atrMult, trailPct, cdBars, addUp, maxAdd) {
    return function (candles) {
      var closes = candles.map(function (c) { return c.c; });
      var ef = ema(closes, f), es = ema(closes, s);
      var rs = rsi(closes, 14);
      var atr = atrCalc(candles, 14);
      var w = new Array(candles.length).fill(0);
      var pos = 0, avg = 0, peak = 0, cd = 0, adds = 0, lastAdd = 0;

      for (var i = 0; i < candles.length; i++) {
        var px = closes[i];
        if (ef[i] === null || es[i] === null || rs[i] === null || atr[i] === null) { w[i] = 0; continue; }
        if (cd > 0) cd--;

        var prevFast = ef[i - 1], prevSlow = es[i - 1];
        var golden = i > 0 && prevFast !== null && prevSlow !== null && prevFast <= prevSlow && ef[i] > es[i];
        var death = i > 0 && prevFast !== null && prevSlow !== null && prevFast >= prevSlow && ef[i] < es[i];

        if (pos === 0) {
          if (golden && rs[i] < 82 && cd === 0) {
            pos = 1; avg = px; peak = px; adds = 0; lastAdd = 0;
          }
        } else {
          if (px > peak) peak = px;
          var reason = '';
          if (death) reason = 'death';
          else if (rs[i] > 84) reason = 'rsi';
          else if (px < avg - atrMult * atr[i]) reason = 'atr';
          else if (peak > 0 && px < peak * (1 - trailPct)) reason = 'trail';
          if (reason) {
            pos = 0; cd = cdBars;
          } else if (golden && adds < maxAdd && px > lastAdd * addUp) {
            adds++; lastAdd = px; // 顺势加仓（用剩余现金的一半）
          }
        }
        w[i] = pos ? Math.min(1, 0.98 + adds * 0.01) : 0;
      }
      return w;
    };
  }

  /* ================= 规则清单（含参数变体） ================= */
  var RULES = [
    { id: 'bh',      name: '买入持有',            family: '基准', tag: '基准', gen: wBH, params: '—',
      desc: '第一天全仓买入，一直持有到期末，作为所有规则的对照基准。' },
    { id: 'ema_9_21',  name: '双均线趋势 9/21',   family: '趋势', tag: '趋势', gen: wEMA(9, 21),  params: 'EMA9 / EMA21',
      desc: '快线上穿慢线全仓做多，下穿清仓。短周期，反应快、换手高。' },
    { id: 'ema_12_26', name: '双均线趋势 12/26',  family: '趋势', tag: '趋势', gen: wEMA(12, 26), params: 'EMA12 / EMA26',
      desc: '经典参数，过滤掉一部分日内噪音，适合小时线。' },
    { id: 'ema_20_50', name: '双均线趋势 20/50',  family: '趋势', tag: '趋势', gen: wEMA(20, 50), params: 'EMA20 / EMA50',
      desc: '慢周期，只吃主升段，回撤小但会错过急涨初期。' },
    { id: 'rsi_28_68', name: 'RSI 超跌反转 28/68', family: '反转', tag: '反转', gen: wRSI(28, 68), params: 'RSI14 <28 买 / >68 卖',
      desc: '恐慌超卖时承接，反弹到偏强区离场，典型左侧反转。' },
    { id: 'rsi_35_65', name: 'RSI 超跌反转 35/65', family: '反转', tag: '反转', gen: wRSI(35, 65), params: 'RSI14 <35 买 / >65 卖',
      desc: '更早进场、更早离场，交易次数更多。' },
    { id: 'boll_20_2', name: '布林带下轨回归',     family: '反转', tag: '反转', gen: wBoll(20, 2), params: 'BOLL 20, 2σ',
      desc: '跌破下轨视为超跌进场，回到中轨即离场。' },
    { id: 'boll_20_24',name: '布林带深度回归',     family: '反转', tag: '反转', gen: wBoll(20, 2.4), params: 'BOLL 20, 2.4σ',
      desc: '只在极端偏离时进场，信号少、胜率高。' },
    { id: 'donch_20',  name: '唐奇安突破 20/10',   family: '突破', tag: '突破', gen: wDonch(20, 10), params: '20 周期高点/10 周期低点',
      desc: '突破前 20 根最高价追多，跌破 10 根最低价离场。' },
    { id: 'donch_55',  name: '唐奇安突破 55/20',   family: '突破', tag: '突破', gen: wDonch(55, 20), params: '55 周期高点/20 周期低点',
      desc: '大级别突破，交易很少，只做趋势最强的一段。' },
    { id: 'macd_12_26',name: 'MACD 金叉 12/26',    family: '趋势', tag: '趋势', gen: wMACD(12, 26, 9), params: '12 / 26 / 9',
      desc: 'DIF 上穿 DEA 进场，下穿离场。' },
    { id: 'macd_8_21', name: 'MACD 快线 8/21',     family: '趋势', tag: '趋势', gen: wMACD(8, 21, 5), params: '8 / 21 / 5',
      desc: '更灵敏的 MACD，适合波动剧烈的山寨币。' },
    { id: 'ladder_8_18',  name: '左侧阶梯 8%/18%', family: '左侧', tag: '左侧', gen: wLadder(0.08, 0.18), params: '每跌 8% 加 1/3，+18% 止盈',
      desc: '首笔 1/3 仓，每下跌 8% 再加 1/3，最多三笔；反弹超均价 18% 一次性止盈后重来。' },
    { id: 'ladder_12_25', name: '左侧阶梯 12%/25%', family: '左侧', tag: '左侧', gen: wLadder(0.12, 0.25), params: '每跌 12% 加 1/3，+25% 止盈',
      desc: '加仓间距更宽、目标更高，适合大级别磨底。' },
    { id: 'dryup_07',  name: '缩量筑底吸筹 0.7',   family: '量价', tag: '量价', gen: wDryUp(0.7, 0.12), params: '5日均量/20日均量 <0.7',
      desc: '成交量萎缩到 20 日均量的 70% 以下、价格站上 EMA20 附近时建仓；放量滞涨或获利 12% 离场。' },
    { id: 'dryup_055', name: '极度缩量吸筹 0.55',  family: '量价', tag: '量价', gen: wDryUp(0.55, 0.18), params: '5日均量/20日均量 <0.55',
      desc: '只在地量时进场，进场更少、持仓更久，目标 18%。' },
    { id: 'grid_10',   name: 'ATR 均值网格 1.0',   family: '网格', tag: '网格', gen: wGrid(1.0), params: '±1 ATR 一档',
      desc: '以 EMA100 为中枢，价格每偏离 1 个 ATR 调整 25% 仓位，越跌越买、越涨越卖。' },
    { id: 'grid_16',   name: 'ATR 均值网格 1.6',   family: '网格', tag: '网格', gen: wGrid(1.6), params: '±1.6 ATR 一档',
      desc: '档位更宽，仓位变化更缓，适合宽幅震荡。' },
    { id: 'guard_8_21', name: '攻守兼备 8/21', family: '趋势', tag: '趋势', gen: wGuard(8, 21, 2.2, 0.12, 16, 1.01, 2), params: 'EMA8/21 金叉 · 2.2ATR · 12% 移动止损', allIn: true, minNotionalPct: 0.004,
      desc: 'EMA8/21 金叉（RSI14<82）满仓入场，再次金叉且浮盈则顺势加仓（最多 2 次）；死叉 / RSI>84 / 跌破均价−2.2ATR / 自最高价回撤 12% 任一触发即清仓，卖出后冷却 16 根 4H（约 2.7 天）再入场。' },
    { id: 'trend_50_3',  name: '趋势+移动止损 50/3ATR', family: '趋势', tag: '趋势', gen: wTrend(50, 3), params: 'EMA50 / 3×ATR 追踪',
      desc: '站上 EMA50 进场，回撤 3 个 ATR 才离场，让利润奔跑。' },
    { id: 'trend_100_4', name: '趋势+移动止损 100/4ATR', family: '趋势', tag: '趋势', gen: wTrend(100, 4), params: 'EMA100 / 4×ATR 追踪',
      desc: '更长周期、更宽的止损，几乎只做一次大波段。' }
  ];

  /* ================= 撮合引擎 ================= */
  function runSeries(candles, weights, opt) {
    var n = candles.length;
    var fee = opt.fee, slip = opt.slip, capital = opt.capital;
    var cash = capital, pos = 0;
    var eq = new Float64Array(n);
    var trades = [];
    var minNotional = capital * (opt.minNotionalPct || 0.02);
    var rebalPct = opt.rebalPct || 0.03;

    var lvlPrev = 0;
    for (var i = 0; i < n; i++) {
      var px = candles[i].o || candles[i].c;
      if (i > 0 && px > 0) {
        var w = Math.max(0, Math.min(1, weights[i - 1] || 0));
        if (opt.allIn) {
          /* 全进全出模式：目标 0 一次卖光；从空仓建仓用 98% 现金；
             仓位等级上调（顺势加仓）用剩余现金一半 */
          if (w === 0 && pos > 0) {
            var sp = px * (1 - slip), gnot = pos * sp, gfee = gnot * fee;
            cash += gnot - gfee;
            trades.push({ t: candles[i].t, side: 'sell', price: sp, qty: pos, notional: gnot, fee: gfee });
            pos = 0;
          } else if (w > 0 && pos === 0) {
            var budget0 = cash * 0.98;
            var bp = px * (1 + slip);
            var q0 = budget0 / (bp * (1 + fee));
            if (q0 > 0) {
              var n0 = q0 * bp, c0 = n0 * fee;
              cash -= n0 + c0; pos += q0;
              trades.push({ t: candles[i].t, side: 'buy', price: bp, qty: q0, notional: n0, fee: c0 });
            }
          } else if (w > 0 && pos > 0 && w > lvlPrev + 1e-9) {
            var budget1 = cash * 0.5;
            var bp1 = px * (1 + slip);
            var q1 = budget1 / (bp1 * (1 + fee));
            if (q1 > 0 && q1 * bp1 > minNotional) {
              var n1 = q1 * bp1, c1 = n1 * fee;
              cash -= n1 + c1; pos += q1;
              trades.push({ t: candles[i].t, side: 'buy', price: bp1, qty: q1, notional: n1, fee: c1 });
            }
          }
          lvlPrev = w;
          eq[i] = cash + pos * candles[i].c;
          continue;
        }
        // 目标清仓时一次性卖光，避免跳空/取整造成的分笔零卖
        if (w === 0 && pos > 0) {
          var clrPx = px * (1 - slip);
          var g2 = pos * clrPx, f2 = g2 * fee;
          cash += g2 - f2;
          trades.push({ t: candles[i].t, side: 'sell', price: clrPx, qty: pos, notional: g2, fee: f2 });
          pos = 0;
          eq[i] = cash;
          continue;
        }
        var equity = cash + pos * px;
        var target = w * equity;
        var cur = pos * px;
        var d = target - cur;
        if (Math.abs(d) > Math.max(minNotional, equity * rebalPct)) {
          if (d > 0) {
            var buyPx = px * (1 + slip);
            var qty = Math.min(d / buyPx, cash / (buyPx * (1 + fee)));
            if (qty > 0 && qty * buyPx > minNotional) {
              var notional = qty * buyPx;
              var cost = notional * fee;
              cash -= notional + cost;
              pos += qty;
              trades.push({ t: candles[i].t, side: 'buy', price: buyPx, qty: qty, notional: notional, fee: cost });
            }
          } else {
            var sellPx = px * (1 - slip);
            var q2 = Math.min(pos, (-d) / sellPx);
            if (q2 > 0 && q2 * sellPx > minNotional) {
              var notional2 = q2 * sellPx;
              var cost2 = notional2 * fee;
              cash += notional2 - cost2;
              pos -= q2;
              trades.push({ t: candles[i].t, side: 'sell', price: sellPx, qty: q2, notional: notional2, fee: cost2 });
            }
          }
        }
      }
      eq[i] = cash + pos * candles[i].c;
    }
    return { eq: eq, trades: trades, finalEq: eq[n - 1], capital: capital };
  }

  function roundTrips(trades) {
    var lots = [], closed = [];
    for (var i = 0; i < trades.length; i++) {
      var tr = trades[i];
      if (tr.side === 'buy') lots.push({ qty: tr.qty, price: tr.price, t: tr.t });
      else {
        var remain = tr.qty;
        while (remain > 1e-12 && lots.length) {
          var lot = lots[0];
          var q = Math.min(lot.qty, remain);
          closed.push({
            entryT: lot.t, exitT: tr.t,
            entryP: lot.price, exitP: tr.price, qty: q,
            ret: tr.price / lot.price - 1 + 0 // 含方向的手续费在净值中体现
          });
          lot.qty -= q;
          remain -= q;
          if (lot.qty <= 1e-12) lots.shift();
        }
      }
    }
    return closed;
  }

  /* ================= 区间指标 ================= */
  function sliceMetrics(run, candles, i0, i1, closed) {
    if (i1 <= i0) return null;
    var startEq = run.eq[i0], endEq = run.eq[i1];
    var ret = endEq / startEq - 1;
    var peak = -Infinity, mdd = 0;
    for (var i = i0; i <= i1; i++) {
      if (run.eq[i] > peak) peak = run.eq[i];
      var dd = run.eq[i] / peak - 1;
      if (dd < mdd) mdd = dd;
    }
    var sum = 0, sum2 = 0, cnt = 0;
    for (var j = i0 + 1; j <= i1; j++) {
      var r = run.eq[j] / run.eq[j - 1] - 1;
      sum += r; sum2 += r * r; cnt++;
    }
    var mean = cnt ? sum / cnt : 0;
    var varr = cnt ? Math.max(0, sum2 / cnt - mean * mean) : 0;
    var sd = Math.sqrt(varr);
    var sharpe = sd > 0 ? (mean / sd) * Math.sqrt(24 * 365) : 0;

    var t0 = candles[i0].t, t1 = candles[i1].t;
    var wt = closed.filter(function (x) { return x.exitT >= t0 && x.exitT <= t1; });
    var wins = wt.filter(function (x) { return x.ret > 0; }).length;
    var winRate = wt.length ? wins / wt.length : 0;
    var avgWin = 0, avgLoss = 0, nw = 0, nl = 0;
    wt.forEach(function (x) {
      if (x.ret > 0) { avgWin += x.ret; nw++; } else { avgLoss += x.ret; nl++; }
    });
    avgWin = nw ? avgWin / nw : 0;
    avgLoss = nl ? avgLoss / nl : 0;

    return {
      ret: ret,
      mdd: mdd,
      sharpe: sharpe,
      trades: wt.length,
      winRate: winRate,
      avgWin: avgWin,
      avgLoss: avgLoss,
      endEq: endEq,
      pf: (avgWin * wins) / Math.abs(avgLoss * (wt.length - wins) || 1)
    };
  }

  /* ================= 主分析 ================= */
  var WINDOWS = [
    { id: '7d',  label: '近 7 日',  days: 7,   weight: 0.10 },
    { id: '1m',  label: '近 1 月',  days: 30,  weight: 0.15 },
    { id: '3m',  label: '近 3 月',  days: 90,  weight: 0.25 },
    { id: '6m',  label: '近 6 月',  days: 180, weight: 0.25 },
    { id: '12m', label: '近 12 月', days: 365, weight: 0.25 }
  ];

  // 单条规则在单个区间的综合表现分：收益为主，回撤打折
  function perfScore(m) {
    if (!m) return -999;
    var retPct = m.ret * 100;
    var ddPct = Math.abs(m.mdd) * 100;
    return retPct - 0.55 * ddPct + Math.min(m.trades, 30) * 0.06;
  }

  function analyze(candlesBySym, options) {
    options = options || {};
    var capital = options.capital || 10000;
    var fee = options.fee != null ? options.fee : 0.001;
    var slip = options.slip != null ? options.slip : 0.0005;

    var result = {
      generatedAt: Date.now(),
      windows: WINDOWS,
      rules: RULES.map(function (r) {
        return { id: r.id, name: r.name, family: r.family, tag: r.tag, desc: r.desc, params: r.params };
      }),
      symbols: {},
      ranking: []
    };

    Object.keys(candlesBySym).forEach(function (sym) {
      var candles = candlesBySym[sym];
      if (!candles || candles.length < 120) return;
      var n = candles.length;
      var endT = candles[n - 1].t;

      var runs = [];
      RULES.forEach(function (rule) {
        var weights;
        try { weights = rule.gen(candles); } catch (e) { weights = candles.map(function () { return 0; }); }
        var run = runSeries(candles, weights, { capital: capital, fee: fee, slip: slip,
          rebalPct: rule.rebalPct, minNotionalPct: rule.minNotionalPct, allIn: rule.allIn });
        var closed = roundTrips(run.trades);
        runs.push({ rule: rule, run: run, closed: closed });
      });

      var tradesByRule = {};
      runs.forEach(function (r) { tradesByRule[r.rule.id] = r.run.trades.slice(-400); });

      var winStats = {};
      WINDOWS.forEach(function (w) {
        var t0 = endT - w.days * DAY;
        var i0 = 0;
        for (var i = 0; i < n; i++) { if (candles[i].t >= t0) { i0 = i; break; } }
        // 数据不足的区间：用现有最早一根
        if (i0 >= n - 24) i0 = Math.max(0, n - 24);
        var i1 = n - 1;

        var rows = runs.map(function (r) {
          var m = sliceMetrics(r.run, candles, i0, i1, r.closed);
          return {
            id: r.rule.id, name: r.rule.name, family: r.rule.family, tag: r.rule.tag,
            params: r.rule.params, desc: r.rule.desc,
            ret: m ? m.ret : 0, mdd: m ? m.mdd : 0, sharpe: m ? m.sharpe : 0,
            trades: m ? m.trades : 0, winRate: m ? m.winRate : 0,
            perf: perfScore(m),
            bars: i1 - i0
          };
        });
        rows.sort(function (a, b) { return b.perf - a.perf; });
        var bh = rows.filter(function (r) { return r.id === 'bh'; })[0] || null;
        var rets = rows.map(function (r) { return r.ret; }).slice().sort(function (a, b) { return a - b; });
        var median = rets.length ? rets[Math.floor(rets.length / 2)] : 0;
        winStats[w.id] = {
          best: rows[0], rows: rows, i0: i0, i1: i1,
          coverage: (i1 - i0) + 1, bh: bh, median: median
        };
      });

      // 详情图 / 综合排名：用「跨周期最稳规则」——一条规则贯穿 5 个区间，
      // 避免每个区间事后挑最优造成的选择偏差
      var bestOverall = null;
      runs.forEach(function (r) {
        var sc = 0, ws = 0;
        WINDOWS.forEach(function (w) {
          var t0 = endT - w.days * DAY;
          var i0 = 0;
          for (var i = 0; i < n; i++) { if (candles[i].t >= t0) { i0 = i; break; } }
          if (i0 >= n - 24) i0 = Math.max(0, n - 24);
          var m = sliceMetrics(r.run, candles, i0, n - 1, r.closed);
          sc += perfScore(m) * w.weight; ws += w.weight;
        });
        sc = ws ? sc / ws : 0;
        if (!bestOverall || sc > bestOverall.score) bestOverall = { rule: r.rule, score: sc, run: r.run, closed: r.closed };
      });

      var composite = bestOverall ? bestOverall.score : 0;
      var stableId = bestOverall ? bestOverall.rule.id : null;
      var stableWindows = {};
      WINDOWS.forEach(function (w) {
        var row = winStats[w.id].rows.filter(function (r) { return r.id === stableId; })[0];
        stableWindows[w.id] = row || null;
      });

      result.symbols[sym] = {
        sym: sym,
        bars: n,
        firstT: candles[0].t,
        lastT: endT,
        windows: winStats,
        composite: composite,
        stableId: stableId,
        stableWindows: stableWindows,
        bestRule: bestOverall ? { id: bestOverall.rule.id, name: bestOverall.rule.name, score: bestOverall.score } : null,
        curve: downsample(bestOverall ? bestOverall.run.eq : [], 240),
        curveT: downsample(candles.map(function (c) { return c.t; }), 240),
        lastClose: candles[n - 1].c,
        bestTrades: bestOverall ? bestOverall.run.trades.slice(-40).reverse() : [],
        tradesByRule: tradesByRule
      };
    });

    // 综合排名
    result.ranking = Object.keys(result.symbols).map(function (s) {
      var d = result.symbols[s];
      return {
        sym: s, composite: d.composite,
        stableRule: d.bestRule,
        stableWindows: d.stableWindows,
        windows: WINDOWS.reduce(function (acc, w) {
          var b = d.windows[w.id].best;
          acc[w.id] = b ? { ret: b.ret, mdd: b.mdd, name: b.name, id: b.id, trades: b.trades, winRate: b.winRate } : null;
          return acc;
        }, {}),
        bestRule: d.bestRule
      };
    }).sort(function (a, b) {
      if (Math.abs(b.composite - a.composite) > 0.05) return b.composite - a.composite;
      var ra = a.stableWindows['12m'] ? a.stableWindows['12m'].ret : 0;
      var rb = b.stableWindows['12m'] ? b.stableWindows['12m'].ret : 0;
      return rb - ra;
    });

    result.ranking.forEach(function (r, i) { r.rank = i + 1; });

    /* ---- 统一策略：五币共用同一条规则（五币 × 五区间加权 perf 平均最优） ---- */
    var uni = null;
    var pinned = options.ruleId ? RULES.filter(function (r) { return r.id === options.ruleId; })[0] : null;
    (pinned ? [pinned] : RULES).forEach(function (rule) {
      var sc = 0, ws = 0;
      WINDOWS.forEach(function (w) {
        var sum = 0, cnt = 0;
        Object.keys(result.symbols).forEach(function (sym) {
          var row = result.symbols[sym].windows[w.id].rows.filter(function (x) { return x.id === rule.id; })[0];
          if (row) { sum += row.perf; cnt++; }
        });
        if (cnt) { sc += (sum / cnt) * w.weight; ws += w.weight; }
      });
      var score = ws ? sc / ws : -999;
      if (!uni || score > uni.score) {
        uni = { id: rule.id, name: rule.name, family: rule.family, params: rule.params, desc: rule.desc, score: score };
      }
    });
    result.unified = uni;
    if (uni) {
      Object.keys(result.symbols).forEach(function (sym) {
        var d = result.symbols[sym];
        d.unifiedWindows = {};
        var sc = 0, ws = 0;
        WINDOWS.forEach(function (w) {
          var row = d.windows[w.id].rows.filter(function (x) { return x.id === uni.id; })[0];
          d.unifiedWindows[w.id] = row || null;
          if (row) { sc += row.perf * w.weight; ws += w.weight; }
        });
        d.unifiedComposite = ws ? sc / ws : 0;
      });
      result.ranking.forEach(function (r) {
        var d = result.symbols[r.sym];
        r.unifiedWindows = d.unifiedWindows;
        r.unifiedComposite = d.unifiedComposite;
      });
    }

    // 规则维度排名（跨币种平均）
    result.ruleRanking = WINDOWS.reduce(function (acc, w) {
      var byRule = {};
      Object.keys(result.symbols).forEach(function (s) {
        result.symbols[s].windows[w.id].rows.forEach(function (r) {
          if (!byRule[r.id]) byRule[r.id] = { id: r.id, name: r.name, family: r.family, params: r.params, desc: r.desc, perf: 0, ret: 0, mdd: 0, winRate: 0, trades: 0, cnt: 0 };
          var a = byRule[r.id];
          a.perf += r.perf; a.ret += r.ret; a.mdd += Math.abs(r.mdd); a.winRate += r.winRate; a.trades += r.trades; a.cnt++;
        });
      });
      acc[w.id] = Object.keys(byRule).map(function (k) {
        var a = byRule[k];
        return {
          id: a.id, name: a.name, family: a.family, params: a.params, desc: a.desc,
          perf: a.perf / a.cnt, ret: a.ret / a.cnt, mdd: a.mdd / a.cnt,
          winRate: a.winRate / a.cnt, trades: Math.round(a.trades / a.cnt)
        };
      }).sort(function (x, y) { return y.perf - x.perf; });
      return acc;
    }, {});

    return result;
  }

  function downsample(arr, target) {
    if (!arr || !arr.length) return [];
    var step = Math.max(1, Math.floor(arr.length / target));
    var out = [];
    for (var i = 0; i < arr.length; i += step) out.push(arr[i]);
    if (out[out.length - 1] !== arr[arr.length - 1]) out.push(arr[arr.length - 1]);
    return out;
  }

  global.Backtest = {
    analyze: analyze,
    RULES: RULES,
    WINDOWS: WINDOWS,
    _ind: { sma: sma, ema: ema, rsi: rsi, atr: atrCalc, boll: boll, macd: macdCalc }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = global.Backtest;
})(typeof window !== 'undefined' ? window : globalThis);
