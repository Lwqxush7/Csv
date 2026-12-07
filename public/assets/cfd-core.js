(function (globalScope) {
  'use strict';

  const DEFAULT_TF_SEC = {
    M1: 60,
    M3: 180,
    M5: 300,
    M15: 900,
    M30: 1800,
    H1: 3600,
    H2: 7200,
    H4: 14400,
    D1: 86400,
    W1: 604800,
    MN1: 2592000
  };
  const DEFAULT_INTRADAY_TFS = new Set(['M1', 'M3', 'M5', 'M15', 'M30', 'H1', 'H2', 'H4']);
  const isoUtc = ts => new Date(ts * 1000).toISOString().replace('.000Z', 'Z');

  let nyFmt = null;
  function coreGetNyCloseTradingDate(ts) {
    if (!nyFmt) {
      nyFmt = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        weekday: 'short',
        hour12: false
      });
    }
    const parts = nyFmt.formatToParts(new Date(ts * 1000));
    const p = {};
    for (const part of parts) {
      if (part.type !== 'literal') p[part.type] = part.value;
    }
    const year = Number(p.year);
    const month = Number(p.month);
    const day = Number(p.day);
    const hour = Number(p.hour) === 24 ? 0 : Number(p.hour);
    const weekday = p.weekday;
    if (weekday === 'Sat') return Math.floor(Date.UTC(year, month - 1, day - 1) / 1000);
    if (weekday === 'Sun' && hour < 17) return Math.floor(Date.UTC(year, month - 1, day - 2) / 1000);
    if (weekday === 'Fri' && hour >= 17) return Math.floor(Date.UTC(year, month - 1, day) / 1000);
    if (hour >= 17) return Math.floor(Date.UTC(year, month - 1, day + 1) / 1000);
    return Math.floor(Date.UTC(year, month - 1, day) / 1000);
  }

  function formatVolumeValue(rawVol, volPrecision = 'auto', forceInt = false) {
    const v = Math.max(0, Number(rawVol || 0) || 0);
    if (forceInt || volPrecision === 'int') return String(Math.round(v));
    if (Math.abs(v - Math.round(v)) < 1e-9) return String(Math.round(v));
    return String(Number(v.toFixed(6)));
  }

  function getPropJournalContractInfo(pairRaw) {
    const clean = String(pairRaw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!clean) return { size: 1, recognized: true };
    if (clean === 'XAUUSD' || clean.startsWith('XAU')) return { size: 100, recognized: true };
    if (clean === 'XAGUSD' || clean.startsWith('XAG')) return { size: 5000, recognized: true };
    const indexSymbols = new Set([
      'NAS100', 'US30', 'SPX', 'SPX500', 'US500', 'US100', 'USTEC',
      'USATECHIDXUSD', 'USA30IDXUSD', 'USA500IDXUSD', 'NDX', 'DJI',
      'DAX', 'DE40', 'GER40', 'UK100', 'JP225', 'FRA40'
    ]);
    if (indexSymbols.has(clean)) return { size: 1, recognized: true };
    if (clean === 'BTCUSD') return { size: 1, recognized: true };
    const fx = new Set([
      'USD', 'EUR', 'GBP', 'JPY', 'CHF', 'AUD', 'NZD', 'CAD',
      'TRY', 'SEK', 'NOK', 'DKK', 'PLN', 'ZAR', 'SGD', 'HKD', 'MXN', 'CNH'
    ]);
    if (clean.length === 6) {
      const base = clean.slice(0, 3);
      const quote = clean.slice(3, 6);
      if (base !== quote && fx.has(base) && fx.has(quote)) return { size: 100000, recognized: true };
    }
    return { size: 1, recognized: false };
  }

  function calculateEMA(bars, period) {
    if (!bars || bars.length < period) return [];
    const k = 2 / (period + 1);
    let sum = 0;
    for (let i = 0; i < period; i++) sum += bars[i].close;
    let ema = sum / period;
    const out = [{ time: bars[period - 1].time, value: ema }];
    for (let i = period; i < bars.length; i++) {
      ema = bars[i].close * k + ema * (1 - k);
      out.push({ time: bars[i].time, value: ema });
    }
    return out;
  }

  function calculateBollingerBands(bars, period = 20, mult = 2) {
    if (!Array.isArray(bars) || bars.length < period) return { upper: [], middle: [], lower: [] };
    const upper = [];
    const middle = [];
    const lower = [];
    for (let i = period - 1; i < bars.length; i++) {
      let sum = 0;
      for (let j = i - period + 1; j <= i; j++) sum += bars[j].close;
      const sma = sum / period;
      let varSum = 0;
      for (let j = i - period + 1; j <= i; j++) {
        const d = bars[j].close - sma;
        varSum += d * d;
      }
      const std = Math.sqrt(varSum / period);
      const t = bars[i].time;
      middle.push({ time: t, value: sma });
      upper.push({ time: t, value: sma + mult * std });
      lower.push({ time: t, value: Math.max(0, sma - mult * std) });
    }
    return { upper, middle, lower };
  }

  function calculateDailyVWAP(bars) {
    if (!Array.isArray(bars) || !bars.length) return [];
    const out = [];
    let curDay = -1;
    let pvSum = 0;
    let volSum = 0;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const dayKey = Math.floor(b.time / 86400) * 86400;
      if (dayKey !== curDay) {
        curDay = dayKey;
        pvSum = 0;
        volSum = 0;
      }
      const typical = (b.high + b.low + b.close) / 3;
      const effVol = Number(b.volume) > 0 ? Number(b.volume) : 1;
      pvSum += typical * effVol;
      volSum += effVol;
      out.push({ time: b.time, value: volSum > 0 ? pvSum / volSum : typical });
    }
    return out;
  }

  function computeRulerMeasurement(barA, barB, allBars = null) {
    if (!barA || !barB) return null;
    const first = barA.time <= barB.time ? barA : barB;
    const second = barA.time <= barB.time ? barB : barA;
    const priceDiff = second.close - first.close;
    const pctDiff = first.close > 0 ? (priceDiff / first.close) * 100 : 0;
    const durationSec = Math.max(0, second.time - first.time);
    let barCount = 2;
    let highMax = Math.max(first.high, second.high);
    let lowMin = Math.min(first.low, second.low);
    if (Array.isArray(allBars) && allBars.length) {
      let i1 = -1;
      let i2 = -1;
      for (let i = 0; i < allBars.length; i++) {
        if (allBars[i].time === first.time) i1 = i;
        if (allBars[i].time === second.time) i2 = i;
      }
      if (i1 >= 0 && i2 >= i1) {
        barCount = (i2 - i1) + 1;
        highMax = -Infinity;
        lowMin = Infinity;
        for (let i = i1; i <= i2; i++) {
          if (allBars[i].high > highMax) highMax = allBars[i].high;
          if (allBars[i].low < lowMin) lowMin = allBars[i].low;
        }
      }
    }
    return {
      startTime: first.time,
      endTime: second.time,
      startClose: first.close,
      endClose: second.close,
      priceDiff,
      pctDiff,
      highMax,
      lowMin,
      spanRange: Math.max(0, highMax - lowMin),
      barCount,
      durationSec
    };
  }

  function computeFibonacciLevels(barA, barB) {
    if (!barA || !barB) return null;
    const first = barA.time <= barB.time ? barA : barB;
    const second = barA.time <= barB.time ? barB : barA;
    const hi = Math.max(first.high, second.high, first.close, second.close);
    const lo = Math.min(first.low, second.low, first.close, second.close);
    const span = Math.max(0, hi - lo);
    const isUp = second.close >= first.close;
    const ratios = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
    const levels = ratios.map(r => ({
      ratio: r,
      label: `Fib ${(r * 100).toFixed(1).replace('.0', '')}%`,
      price: isUp ? (hi - r * span) : (lo + r * span)
    }));
    return { high: hi, low: lo, span, isUp, levels };
  }

  function computeDynamicSubPaneLayout(activeFlags = {}) {
    const orderedKeys = ['volume', 'rsi', 'macd', 'stoch'].filter(k => Boolean(activeFlags?.[k]));
    const count = orderedKeys.length;
    const scales = {
      volume: { top: 0.80, bottom: 0 },
      rsi: { top: 0.78, bottom: 0.02 },
      macd: { top: 0.78, bottom: 0.02 },
      stoch: { top: 0.78, bottom: 0.02 }
    };
    if (count === 0) {
      return { mainMargins: { top: 0.06, bottom: 0.03 }, scales, activeCount: 0 };
    }
    const totalBottomZone = Math.min(0.48, 0.14 * count);
    const mainBottom = totalBottomZone + 0.03;
    const zoneStartTop = 1 - totalBottomZone;
    const slot = totalBottomZone / count;
    const gap = count > 1 ? 0.015 : 0;
    orderedKeys.forEach((k, idx) => {
      const bandTop = zoneStartTop + idx * slot + (idx > 0 ? gap * 0.5 : 0);
      const bandBot = 1 - (zoneStartTop + (idx + 1) * slot) + (idx < count - 1 ? gap * 0.5 : 0.01);
      scales[k] = {
        top: Number(Math.max(0.45, bandTop).toFixed(3)),
        bottom: Number(Math.max(0, Math.min(0.45, bandBot)).toFixed(3))
      };
    });
    return { mainMargins: { top: 0.06, bottom: Number(mainBottom.toFixed(3)) }, scales, activeCount: count };
  }

  function findNearestBarTime(bars, targetSec, maxDiffSec = Infinity) {
    if (!Array.isArray(bars) || !bars.length || !Number.isFinite(Number(targetSec))) return null;
    const target = Number(targetSec);
    let lo = 0;
    let hi = bars.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const t = bars[mid].time;
      if (t === target) return t;
      if (t < target) lo = mid + 1;
      else hi = mid - 1;
    }
    let bestTime = null;
    let bestDiff = Infinity;
    for (const idx of [hi, lo]) {
      if (idx >= 0 && idx < bars.length) {
        const diff = Math.abs(bars[idx].time - target);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestTime = bars[idx].time;
        }
      }
    }
    return (bestTime !== null && bestDiff <= maxDiffSec) ? bestTime : null;
  }

  function computeRiskRewardPlan(entryBar, slBar, tpRatios = [1, 2, 3]) {
    if (!entryBar || !slBar) return null;
    const entry = Number(entryBar.close);
    if (!Number.isFinite(entry)) return null;
    let isLong = true;
    let sl = Number(slBar.low);
    if (Number.isFinite(Number(slBar.low)) && Number(slBar.low) < entry) {
      isLong = true;
      sl = Number(slBar.low);
    } else if (Number.isFinite(Number(slBar.high)) && Number(slBar.high) > entry) {
      isLong = false;
      sl = Number(slBar.high);
    } else {
      sl = Number(slBar.close);
      isLong = sl <= entry;
    }
    const riskAbs = Math.abs(entry - sl);
    if (!(riskAbs > 0)) return null;
    const riskPct = entry !== 0 ? (riskAbs / Math.abs(entry)) * 100 : 0;
    const ratios = Array.isArray(tpRatios) && tpRatios.length ? tpRatios : [1, 2, 3];
    const targets = ratios.map(r => {
      const mult = Math.max(0.5, Number(r) || 1);
      const price = isLong ? (entry + riskAbs * mult) : (entry - riskAbs * mult);
      return { ratio: mult, label: `TP ${mult}R`, price };
    });
    return { isLong, side: isLong ? 'LONG' : 'SHORT', entry, sl, riskAbs, riskPct, targets };
  }

  function calculateATR(bars, period = 14) {
    if (!Array.isArray(bars) || bars.length < period) return [];
    const trs = [];
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      if (i === 0) {
        trs.push(Math.max(0, b.high - b.low));
      } else {
        const pc = bars[i - 1].close;
        trs.push(Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc)));
      }
    }
    let sum = 0;
    for (let i = 0; i < period; i++) sum += trs[i];
    let atr = sum / period;
    const out = [{ time: bars[period - 1].time, value: atr }];
    for (let i = period; i < bars.length; i++) {
      atr = ((atr * (period - 1)) + trs[i]) / period;
      out.push({ time: bars[i].time, value: atr });
    }
    return out;
  }

  function calculateRSI(bars, period = 14) {
    if (!Array.isArray(bars) || bars.length <= period) return [];
    let gainSum = 0;
    let lossSum = 0;
    for (let i = 1; i <= period; i++) {
      const ch = bars[i].close - bars[i - 1].close;
      if (ch > 0) gainSum += ch;
      else if (ch < 0) lossSum += -ch;
    }
    let avgGain = gainSum / period;
    let avgLoss = lossSum / period;
    const toRsi = (g, l) => l === 0 ? (g === 0 ? 50 : 100) : (100 - (100 / (1 + (g / l))));
    const out = [{ time: bars[period].time, value: toRsi(avgGain, avgLoss) }];
    for (let i = period + 1; i < bars.length; i++) {
      const ch = bars[i].close - bars[i - 1].close;
      const gain = ch > 0 ? ch : 0;
      const loss = ch < 0 ? -ch : 0;
      avgGain = ((avgGain * (period - 1)) + gain) / period;
      avgLoss = ((avgLoss * (period - 1)) + loss) / period;
      out.push({ time: bars[i].time, value: toRsi(avgGain, avgLoss) });
    }
    return out;
  }

  function evaluateMarketAlerts(alerts, bars, pair, rsiPeriod = 14) {
    const list = Array.isArray(alerts) ? alerts : [];
    if (!list.length || !Array.isArray(bars) || !bars.length) {
      return { triggered: [], remaining: list.slice() };
    }
    const lastBar = bars[bars.length - 1];
    const rsiArr = calculateRSI(bars, rsiPeriod);
    const lastRsi = rsiArr.length ? rsiArr[rsiArr.length - 1].value : NaN;
    const triggered = [];
    const remaining = [];
    for (const al of list) {
      if (!al || al.pair !== pair) {
        remaining.push(al);
        continue;
      }
      const target = Number(al.value);
      if (!Number.isFinite(target)) continue;
      let hit = false;
      if (al.cond === 'price_gte' && lastBar.close >= target) hit = true;
      else if (al.cond === 'price_lte' && lastBar.close <= target) hit = true;
      else if (al.cond === 'rsi_lte' && Number.isFinite(lastRsi) && lastRsi <= target) hit = true;
      else if (al.cond === 'rsi_ge' || al.cond === 'rsi_gte') {
        if (Number.isFinite(lastRsi) && lastRsi >= target) hit = true;
      }
      if (hit) {
        triggered.push({ ...al, actualPrice: lastBar.close, actualRsi: lastRsi, triggeredAt: Date.now() });
      } else {
        remaining.push(al);
      }
    }
    return { triggered, remaining };
  }

  function calculateMACD(bars, fast = 12, slow = 26, signalPeriod = 9) {
    if (!Array.isArray(bars) || bars.length < slow) return { macd: [], signal: [], histogram: [] };
    const emaFast = calculateEMA(bars, fast);
    const emaSlow = calculateEMA(bars, slow);
    const fastMap = new Map(emaFast.map(p => [p.time, p.value]));
    const macdLine = [];
    for (const p of emaSlow) {
      const fv = fastMap.get(p.time);
      if (Number.isFinite(fv)) macdLine.push({ time: p.time, value: fv - p.value });
    }
    if (macdLine.length < signalPeriod) return { macd: macdLine, signal: [], histogram: [] };
    const k = 2 / (signalPeriod + 1);
    let sum = 0;
    for (let i = 0; i < signalPeriod; i++) sum += macdLine[i].value;
    let sig = sum / signalPeriod;
    const signal = [{ time: macdLine[signalPeriod - 1].time, value: sig }];
    const histogram = [{ time: macdLine[signalPeriod - 1].time, value: macdLine[signalPeriod - 1].value - sig }];
    for (let i = signalPeriod; i < macdLine.length; i++) {
      sig = macdLine[i].value * k + sig * (1 - k);
      signal.push({ time: macdLine[i].time, value: sig });
      histogram.push({ time: macdLine[i].time, value: macdLine[i].value - sig });
    }
    return { macd: macdLine, signal, histogram };
  }

  function calculateStochastic(bars, kPeriod = 14, dPeriod = 3) {
    if (!Array.isArray(bars) || bars.length < kPeriod) return { k: [], d: [] };
    const kArr = [];
    for (let i = kPeriod - 1; i < bars.length; i++) {
      let hh = -Infinity;
      let ll = Infinity;
      for (let j = i - kPeriod + 1; j <= i; j++) {
        if (bars[j].high > hh) hh = bars[j].high;
        if (bars[j].low < ll) ll = bars[j].low;
      }
      const den = hh - ll;
      const kVal = den > 0 ? ((bars[i].close - ll) / den) * 100 : 50;
      kArr.push({ time: bars[i].time, value: kVal });
    }
    const dArr = [];
    for (let i = dPeriod - 1; i < kArr.length; i++) {
      let sum = 0;
      for (let j = i - dPeriod + 1; j <= i; j++) sum += kArr[j].value;
      dArr.push({ time: kArr[i].time, value: sum / dPeriod });
    }
    return { k: kArr, d: dArr };
  }

  function calculateSuperTrend(bars, period = 10, mult = 3) {
    if (!Array.isArray(bars) || bars.length < period + 1) return [];
    const atrPts = calculateATR(bars, period);
    const atrMap = new Map(atrPts.map(p => [p.time, p.value]));
    const out = [];
    let finalUpper = 0;
    let finalLower = 0;
    let prevFinalUpper = null;
    let prevFinalLower = null;
    let trend = 1;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const atr = atrMap.get(b.time);
      if (!Number.isFinite(atr)) continue;
      const hl2 = (b.high + b.low) / 2;
      const basicUpper = hl2 + mult * atr;
      const basicLower = hl2 - mult * atr;
      if (prevFinalUpper === null) {
        finalUpper = basicUpper;
        finalLower = basicLower;
        trend = b.close >= hl2 ? 1 : -1;
      } else {
        const prevClose = bars[i - 1].close;
        finalUpper = (basicUpper < prevFinalUpper || prevClose > prevFinalUpper) ? basicUpper : prevFinalUpper;
        finalLower = (basicLower > prevFinalLower || prevClose < prevFinalLower) ? basicLower : prevFinalLower;
        if (trend === 1 && b.close < finalLower) trend = -1;
        else if (trend === -1 && b.close > finalUpper) trend = 1;
      }
      prevFinalUpper = finalUpper;
      prevFinalLower = finalLower;
      out.push({
        time: b.time,
        value: trend === 1 ? finalLower : finalUpper,
        trend
      });
    }
    return out;
  }

  function computeHtfOverlayLevels(bars, htf = 'H4') {
    if (!Array.isArray(bars) || !bars.length) return null;
    const bucketSec = htf === 'D1' ? 86400 : 14400;
    const h4Buckets = new Map();
    const d1Buckets = new Map();
    for (const b of bars) {
      const k4 = Math.floor(b.time / bucketSec) * bucketSec;
      const kd = Math.floor(b.time / 86400) * 86400;
      if (!h4Buckets.has(k4)) h4Buckets.set(k4, { open: b.open, high: b.high, low: b.low });
      else {
        const cur = h4Buckets.get(k4);
        if (b.high > cur.high) cur.high = b.high;
        if (b.low < cur.low) cur.low = b.low;
      }
      if (!d1Buckets.has(kd)) d1Buckets.set(kd, { open: b.open, high: b.high, low: b.low });
      else {
        const curD = d1Buckets.get(kd);
        if (b.high > curD.high) curD.high = b.high;
        if (b.low < curD.low) curD.low = b.low;
      }
    }
    const h4Keys = Array.from(h4Buckets.keys()).sort((a, b) => a - b);
    const d1Keys = Array.from(d1Buckets.keys()).sort((a, b) => a - b);
    const h4Ref = h4Buckets.get(h4Keys[h4Keys.length - 1]);
    const d1Ref = d1Buckets.get(d1Keys[d1Keys.length - 1]);
    return {
      htf,
      htfOpen: h4Ref?.open ?? null,
      htfHigh: h4Ref?.high ?? null,
      htfLow: h4Ref?.low ?? null,
      d1Open: d1Ref?.open ?? null,
      d1High: d1Ref?.high ?? null,
      d1Low: d1Ref?.low ?? null
    };
  }

  function computeMultiPairCorrelationMatrix(batchResultsMap, tf = 'H1') {
    const entries = batchResultsMap instanceof Map
      ? Array.from(batchResultsMap.entries())
      : Object.entries(batchResultsMap || {});
    const usable = [];
    for (const [sym, res] of entries) {
      const bars = res?.tfBars?.[tf] || res?.tfBars?.H1 || res?.tfBars?.M15 || res?.tfBars?.D1 || [];
      if (bars.length >= 3) usable.push({ sym, bars });
    }
    if (usable.length < 2) return { pairs: usable.map(u => u.sym), matrix: [], normalizedSeries: [], commonCount: 0 };

    const timeMaps = usable.map(u => new Map(u.bars.map(b => [b.time, b.close])));
    let commonTimes = Array.from(timeMaps[0].keys());
    for (let k = 1; k < timeMaps.length; k++) {
      commonTimes = commonTimes.filter(t => timeMaps[k].has(t));
    }
    commonTimes.sort((a, b) => a - b);
    if (commonTimes.length < 3) return { pairs: usable.map(u => u.sym), matrix: [], normalizedSeries: [], commonCount: commonTimes.length };

    const retSeries = usable.map((_, idx) => {
      const closes = commonTimes.map(t => timeMaps[idx].get(t));
      const rets = [];
      for (let i = 1; i < closes.length; i++) {
        const p0 = closes[i - 1];
        rets.push(p0 > 0 ? (closes[i] - p0) / p0 : 0);
      }
      return rets;
    });

    const pearson = (a, b) => {
      const n = Math.min(a.length, b.length);
      if (n < 2) return 0;
      let sumA = 0, sumB = 0;
      for (let i = 0; i < n; i++) { sumA += a[i]; sumB += b[i]; }
      const meanA = sumA / n;
      const meanB = sumB / n;
      let num = 0, da = 0, db = 0;
      for (let i = 0; i < n; i++) {
        const x = a[i] - meanA;
        const y = b[i] - meanB;
        num += x * y;
        da += x * x;
        db += y * y;
      }
      const den = Math.sqrt(da * db);
      return den > 0 ? Math.max(-1, Math.min(1, num / den)) : 0;
    };

    const matrix = usable.map((_, i) => usable.map((__, j) => (i === j ? 1 : pearson(retSeries[i], retSeries[j]))));
    const normalizedSeries = usable.map((u, idx) => {
      const base = timeMaps[idx].get(commonTimes[0]) || 1;
      return {
        symbol: u.sym,
        points: commonTimes.map(t => ({
          time: t,
          pct: base > 0 ? ((timeMaps[idx].get(t) - base) / base) * 100 : 0
        }))
      };
    });
    return {
      pairs: usable.map(u => u.sym),
      matrix,
      normalizedSeries,
      commonCount: commonTimes.length
    };
  }

  function computeHeikinAshiBars(bars) {
    if (!Array.isArray(bars) || !bars.length) return [];
    const out = [];
    let prevHaOpen = null;
    let prevHaClose = null;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const haClose = (b.open + b.high + b.low + b.close) / 4;
      const haOpen = prevHaOpen === null ? (b.open + b.close) / 2 : (prevHaOpen + prevHaClose) / 2;
      const haHigh = Math.max(b.high, haOpen, haClose);
      const haLow = Math.min(b.low, haOpen, haClose);
      out.push({
        time: b.time,
        open: haOpen,
        high: haHigh,
        low: haLow,
        close: haClose,
        volume: b.volume || 0
      });
      prevHaOpen = haOpen;
      prevHaClose = haClose;
    }
    return out;
  }

  function computeDailyKeyLevels(bars) {
    if (!Array.isArray(bars) || !bars.length) return { pdh: null, pdl: null, midnightOpen: null, asiaHigh: null, asiaLow: null };
    const days = new Map();
    const asiaByDay = new Map();
    let hasIntradayTime = false;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const dayKey = Math.floor(b.time / 86400) * 86400;
      const prev = days.get(dayKey);
      if (!prev) {
        days.set(dayKey, { open: b.open, high: b.high, low: b.low });
      } else {
        if (b.high > prev.high) prev.high = b.high;
        if (b.low < prev.low) prev.low = b.low;
      }
      if ((b.time % 86400) !== 0) hasIntradayTime = true;
      const hr = new Date(b.time * 1000).getUTCHours();
      if (hr >= 21 || hr < 7) {
        const asiaDay = hr >= 21 ? dayKey + 86400 : dayKey;
        const aPrev = asiaByDay.get(asiaDay);
        if (!aPrev) {
          asiaByDay.set(asiaDay, { high: b.high, low: b.low });
        } else {
          if (b.high > aPrev.high) aPrev.high = b.high;
          if (b.low < aPrev.low) aPrev.low = b.low;
        }
      }
    }
    const sortedDays = Array.from(days.keys()).sort((a, b) => a - b);
    const lastDay = days.get(sortedDays[sortedDays.length - 1]);
    const prevDay = sortedDays.length >= 2 ? days.get(sortedDays[sortedDays.length - 2]) : null;
    let asiaHigh = null;
    let asiaLow = null;
    if (hasIntradayTime && asiaByDay.size > 0) {
      const sortedAsia = Array.from(asiaByDay.keys()).sort((a, b) => a - b);
      const latestAsia = asiaByDay.get(sortedAsia[sortedAsia.length - 1]);
      if (latestAsia) {
        asiaHigh = latestAsia.high;
        asiaLow = latestAsia.low;
      }
    }
    return {
      pdh: prevDay ? prevDay.high : null,
      pdl: prevDay ? prevDay.low : null,
      midnightOpen: lastDay ? lastDay.open : null,
      asiaHigh,
      asiaLow
    };
  }

  function computeWeeklyAndPivotLevels(bars) {
    if (!Array.isArray(bars) || !bars.length) {
      return { pwh: null, pwl: null, pp: null, r1: null, s1: null, r2: null, s2: null };
    }
    const days = new Map();
    const weeks = new Map();
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const dayKey = Math.floor(b.time / 86400) * 86400;
      const dPrev = days.get(dayKey);
      if (!dPrev) {
        days.set(dayKey, { high: b.high, low: b.low, close: b.close });
      } else {
        if (b.high > dPrev.high) dPrev.high = b.high;
        if (b.low < dPrev.low) dPrev.low = b.low;
        dPrev.close = b.close;
      }
      const wd = new Date(b.time * 1000).getUTCDay();
      const weekKey = dayKey - (((wd + 6) % 7) * 86400);
      const wPrev = weeks.get(weekKey);
      if (!wPrev) {
        weeks.set(weekKey, { high: b.high, low: b.low });
      } else {
        if (b.high > wPrev.high) wPrev.high = b.high;
        if (b.low < wPrev.low) wPrev.low = b.low;
      }
    }
    const sortedWeeks = Array.from(weeks.keys()).sort((a, b) => a - b);
    const prevWeek = sortedWeeks.length >= 2 ? weeks.get(sortedWeeks[sortedWeeks.length - 2]) : null;
    const sortedDays = Array.from(days.keys()).sort((a, b) => a - b);
    const prevDay = sortedDays.length >= 2 ? days.get(sortedDays[sortedDays.length - 2]) : null;
    let pp = null, r1 = null, s1 = null, r2 = null, s2 = null;
    if (prevDay) {
      pp = (prevDay.high + prevDay.low + prevDay.close) / 3;
      const span = prevDay.high - prevDay.low;
      r1 = 2 * pp - prevDay.low;
      s1 = 2 * pp - prevDay.high;
      r2 = pp + span;
      s2 = pp - span;
    }
    return {
      pwh: prevWeek ? prevWeek.high : null,
      pwl: prevWeek ? prevWeek.low : null,
      pp,
      r1,
      s1,
      r2,
      s2
    };
  }

  function getReplayVisibleSlice(bars, replayState) {
    if (!Array.isArray(bars) || !bars.length) return [];
    if (!replayState?.active || replayState.pickStart || bars.length < 2) return bars;
    const idx = Math.max(1, Math.min(bars.length - 1, Math.floor(Number(replayState.index) || 1)));
    return bars.slice(0, idx + 1);
  }

  function computeComparisonMetrics(baseBars, cmpBars) {
    if (!Array.isArray(baseBars) || !Array.isArray(cmpBars) || !baseBars.length || !cmpBars.length) {
      return { count: 0, meanDiffAbs: 0, maxDiffAbs: 0, meanDiffPct: 0, correlation: 0 };
    }
    const cmpMap = new Map(cmpBars.map(b => [b.time, b]));
    const xs = [];
    const ys = [];
    let sumDiffAbs = 0;
    let sumDiffPct = 0;
    let maxDiffAbs = 0;
    for (let i = 0; i < baseBars.length; i++) {
      const a = baseBars[i];
      const b = cmpMap.get(a.time);
      if (!b) continue;
      const dAbs = Math.abs(a.close - b.close);
      sumDiffAbs += dAbs;
      if (dAbs > maxDiffAbs) maxDiffAbs = dAbs;
      if (a.close > 0) sumDiffPct += (dAbs / a.close) * 100;
      xs.push(a.close);
      ys.push(b.close);
    }
    const count = xs.length;
    if (!count) return { count: 0, meanDiffAbs: 0, maxDiffAbs: 0, meanDiffPct: 0, correlation: 0 };
    const meanX = xs.reduce((s, v) => s + v, 0) / count;
    const meanY = ys.reduce((s, v) => s + v, 0) / count;
    let num = 0, denX = 0, denY = 0;
    for (let i = 0; i < count; i++) {
      const dx = xs[i] - meanX;
      const dy = ys[i] - meanY;
      num += dx * dy;
      denX += dx * dx;
      denY += dy * dy;
    }
    const denom = Math.sqrt(denX * denY);
    const correlation = denom > 0 ? Math.max(-1, Math.min(1, num / denom)) : (sumDiffAbs === 0 ? 1 : 0);
    return {
      count,
      meanDiffAbs: sumDiffAbs / count,
      maxDiffAbs,
      meanDiffPct: sumDiffPct / count,
      correlation
    };
  }

  function computeSessionVolatilityBreakdown(bars, tf, dec = 2) {
    const emptyBucket = () => ({ count: 0, avgRangeAbs: 0, avgRangePct: 0, avgVolume: 0, netReturnPct: 0 });
    if (!DEFAULT_INTRADAY_TFS.has(tf) || !Array.isArray(bars) || !bars.length) {
      return { supported: false, asia: emptyBucket(), london: emptyBucket(), ny: emptyBucket() };
    }
    const acc = {
      asia: { count: 0, sumRng: 0, sumRngPct: 0, sumVol: 0, sumRetPct: 0 },
      london: { count: 0, sumRng: 0, sumRngPct: 0, sumVol: 0, sumRetPct: 0 },
      ny: { count: 0, sumRng: 0, sumRngPct: 0, sumVol: 0, sumRetPct: 0 }
    };
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const d = new Date(b.time * 1000);
      const wd = d.getUTCDay();
      const hr = d.getUTCHours();
      if (wd === 6 || (wd === 0 && hr < 21)) continue;
      const bucketKey = (hr >= 21 || hr < 7) ? 'asia' : (hr < 13 ? 'london' : 'ny');
      const slot = acc[bucketKey];
      const rng = Math.max(0, b.high - b.low);
      slot.count++;
      slot.sumRng += rng;
      if (b.open > 0) {
        slot.sumRngPct += (rng / b.open) * 100;
        slot.sumRetPct += ((b.close - b.open) / b.open) * 100;
      }
      slot.sumVol += Number(b.volume || 0);
    }
    const fin = s => s.count ? ({
      count: s.count,
      avgRangeAbs: Number((s.sumRng / s.count).toFixed(dec)),
      avgRangePct: s.sumRngPct / s.count,
      avgVolume: s.sumVol / s.count,
      netReturnPct: s.sumRetPct
    }) : emptyBucket();
    return {
      supported: true,
      asia: fin(acc.asia),
      london: fin(acc.london),
      ny: fin(acc.ny)
    };
  }

  function computeDataQualityMetrics(bars, tf, dec = 2, gaps = []) {
    if (!Array.isArray(bars) || !bars.length) {
      return {
        totalBars: 0,
        periodChangePct: 0,
        periodHigh: 0,
        periodLow: 0,
        rangePct: 0,
        avgRangeAbs: 0,
        avgRangePct: 0,
        avgVolume: 0,
        zeroVolPct: 100,
        ohlcAnomalies: 0,
        maxFlatStreak: 0,
        maxDrawdownPct: 0,
        maxDrawdownAbs: 0,
        bullishPct: 0,
        maxWinStreak: 0,
        maxLossStreak: 0,
        volatilityStdPct: 0,
        gapCount: Array.isArray(gaps) ? gaps.length : 0,
        completenessPct: 0,
        isSyntheticFlat: false,
        dec
      };
    }
    let periodHigh = -Infinity;
    let periodLow = Infinity;
    let sumRange = 0;
    let sumRangePct = 0;
    let sumVol = 0;
    let zeroVol = 0;
    let flatCount = 0;
    let curFlatStreak = 0;
    let maxFlatStreak = 0;
    let ohlcAnomalies = 0;
    let peakClose = -Infinity;
    let maxDrawdownPct = 0;
    let maxDrawdownAbs = 0;
    let bullishCount = 0;
    let curWinStreak = 0;
    let maxWinStreak = 0;
    let curLossStreak = 0;
    let maxLossStreak = 0;
    const barReturns = [];

    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      if (b.high > periodHigh) periodHigh = b.high;
      if (b.low < periodLow) periodLow = b.low;
      if (b.close >= b.open) {
        bullishCount++;
        if (b.close > b.open) {
          curWinStreak++;
          curLossStreak = 0;
          if (curWinStreak > maxWinStreak) maxWinStreak = curWinStreak;
        } else {
          curWinStreak = 0;
          curLossStreak = 0;
        }
      } else {
        curLossStreak++;
        curWinStreak = 0;
        if (curLossStreak > maxLossStreak) maxLossStreak = curLossStreak;
      }
      if (i > 0 && bars[i - 1].close > 0) {
        barReturns.push(((b.close - bars[i - 1].close) / bars[i - 1].close) * 100);
      }
      if (b.close > peakClose) {
        peakClose = b.close;
      } else if (peakClose > 0) {
        const ddAbs = peakClose - b.close;
        const ddPct = (ddAbs / peakClose) * 100;
        if (ddAbs > maxDrawdownAbs) maxDrawdownAbs = ddAbs;
        if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;
      }
      const rng = Math.max(0, b.high - b.low);
      sumRange += rng;
      if (b.open > 0) sumRangePct += (rng / b.open) * 100;
      const v = Number(b.volume || 0);
      sumVol += v;
      if (v <= 0) zeroVol++;
      if (b.high === b.low && b.open === b.close) {
        flatCount++;
        curFlatStreak++;
        if (curFlatStreak > maxFlatStreak) maxFlatStreak = curFlatStreak;
      } else {
        curFlatStreak = 0;
      }
      if (!(b.open > 0 && b.high > 0 && b.low > 0 && b.close > 0 && b.high >= b.open && b.high >= b.close && b.low <= b.open && b.low <= b.close && b.high >= b.low)) {
        ohlcAnomalies++;
      }
    }
    const firstOpen = bars[0].open;
    const lastClose = bars[bars.length - 1].close;
    const periodChangePct = firstOpen > 0 ? ((lastClose - firstOpen) / firstOpen) * 100 : 0;
    const rangePct = periodLow > 0 ? ((periodHigh - periodLow) / periodLow) * 100 : 0;
    const avgRangeAbs = sumRange / bars.length;
    const avgRangePct = sumRangePct / bars.length;
    const avgVolume = sumVol / bars.length;
    const zeroVolPct = (zeroVol / bars.length) * 100;
    const bullishPct = (bullishCount / bars.length) * 100;
    let volatilityStdPct = 0;
    if (barReturns.length > 1) {
      const meanRet = barReturns.reduce((s, r) => s + r, 0) / barReturns.length;
      const variance = barReturns.reduce((s, r) => s + Math.pow(r - meanRet, 2), 0) / barReturns.length;
      volatilityStdPct = Math.sqrt(variance);
    }
    const isSyntheticFlat = bars.length >= 2 && (flatCount / bars.length) >= 0.8;
    const gapList = Array.isArray(gaps) ? gaps : [];
    let gapSec = 0;
    for (const g of gapList) {
      if (Array.isArray(g) && g.length >= 2 && g[1] > g[0]) gapSec += (g[1] - g[0]);
    }
    const tfSec = DEFAULT_TF_SEC[tf] || 900;
    const spanSec = Math.max(tfSec, (bars[bars.length - 1].time - bars[0].time) + tfSec);
    const totalExpectedSpan = spanSec + gapSec;
    const completenessPct = gapList.length === 0 ? 100 : Math.max(0, Math.min(99.9, (spanSec / totalExpectedSpan) * 100));

    return {
      totalBars: bars.length,
      periodChangePct,
      periodHigh,
      periodLow,
      rangePct,
      avgRangeAbs,
      avgRangePct,
      avgVolume,
      zeroVolPct,
      ohlcAnomalies,
      maxFlatStreak,
      maxDrawdownPct,
      maxDrawdownAbs,
      bullishPct,
      maxWinStreak,
      maxLossStreak,
      volatilityStdPct,
      gapCount: gapList.length,
      completenessPct,
      isSyntheticFlat,
      dec
    };
  }

  function computeWeekdayBreakdown(bars, tf, dec = 2) {
    const dayDefs = [
      { dayIdx: 1, label: 'Pzt' },
      { dayIdx: 2, label: 'Sal' },
      { dayIdx: 3, label: 'Çar' },
      { dayIdx: 4, label: 'Per' },
      { dayIdx: 5, label: 'Cum' }
    ];
    if (!Array.isArray(bars) || !bars.length || tf === 'W1' || tf === 'MN1') {
      return {
        supported: false,
        days: dayDefs.map(d => ({ ...d, count: 0, avgRangeAbs: 0, netReturnPct: 0 })),
        dec
      };
    }
    const buckets = new Map(dayDefs.map(d => [d.dayIdx, { ...d, count: 0, sumRange: 0, firstOpen: null, lastClose: null }]));
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const wd = new Date(b.time * 1000).getUTCDay();
      const cur = buckets.get(wd);
      if (!cur) continue;
      cur.count++;
      cur.sumRange += Math.max(0, b.high - b.low);
      if (cur.firstOpen === null) cur.firstOpen = b.open;
      cur.lastClose = b.close;
    }
    const days = dayDefs.map(d => {
      const b = buckets.get(d.dayIdx);
      const avgRangeAbs = b.count ? b.sumRange / b.count : 0;
      const netReturnPct = b.count && b.firstOpen > 0 ? ((b.lastClose - b.firstOpen) / b.firstOpen) * 100 : 0;
      return { dayIdx: d.dayIdx, label: d.label, count: b.count, avgRangeAbs, netReturnPct };
    });
    return { supported: true, days, dec };
  }

  function computeHourlyVolatilityBreakdown(bars, tf, dec = 2) {
    const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, count: 0, sumRange: 0, sumRetPct: 0, avgRangeAbs: 0, netReturnPct: 0 }));
    if (!DEFAULT_INTRADAY_TFS.has(tf) || !Array.isArray(bars) || !bars.length) {
      return { supported: false, hours, peakHour: null, quietHour: null, bestHour: null, dec };
    }
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const hr = new Date(b.time * 1000).getUTCHours();
      const slot = hours[hr];
      if (!slot) continue;
      slot.count++;
      slot.sumRange += Math.max(0, b.high - b.low);
      if (b.open > 0) slot.sumRetPct += ((b.close - b.open) / b.open) * 100;
    }
    let peakHour = null;
    let quietHour = null;
    let bestHour = null;
    for (const h of hours) {
      if (!h.count) continue;
      h.avgRangeAbs = h.sumRange / h.count;
      h.netReturnPct = h.sumRetPct;
      if (!peakHour || h.avgRangeAbs > peakHour.avgRangeAbs) peakHour = h;
      if (!quietHour || h.avgRangeAbs < quietHour.avgRangeAbs) quietHour = h;
      if (!bestHour || h.netReturnPct > bestHour.netReturnPct) bestHour = h;
    }
    return { supported: true, hours, peakHour, quietHour, bestHour, dec };
  }

  function detectCandlestickPatterns(bars) {
    const counts = { bullEngulf: 0, bearEngulf: 0, pinBull: 0, pinBear: 0, inside: 0 };
    const markers = [];
    const recent = [];
    if (!Array.isArray(bars) || bars.length < 2) {
      return { total: 0, counts, markers, recent };
    }
    for (let i = 1; i < bars.length; i++) {
      const prev = bars[i - 1];
      const cur = bars[i];
      const body = Math.abs(cur.close - cur.open);
      const prevBody = Math.abs(prev.close - prev.open);
      const rng = Math.max(0, cur.high - cur.low);
      const upperWick = cur.high - Math.max(cur.open, cur.close);
      const lowerWick = Math.min(cur.open, cur.close) - cur.low;
      let hit = null;

      if (prev.close < prev.open && cur.close > cur.open && cur.open <= prev.close && cur.close >= prev.open && body > prevBody * 1.05) {
        counts.bullEngulf++;
        hit = { time: cur.time, index: i, code: 'BE', label: 'Yutan Boğa', dir: 'up', color: '#4ade80', position: 'belowBar', shape: 'arrowUp' };
      } else if (prev.close > prev.open && cur.close < cur.open && cur.open >= prev.close && cur.close <= prev.open && body > prevBody * 1.05) {
        counts.bearEngulf++;
        hit = { time: cur.time, index: i, code: 'SE', label: 'Yutan Ayı', dir: 'down', color: '#f87171', position: 'aboveBar', shape: 'arrowDown' };
      } else if (rng > 0 && lowerWick >= Math.max(body * 2, rng * 0.55) && upperWick <= rng * 0.25) {
        counts.pinBull++;
        hit = { time: cur.time, index: i, code: 'PB', label: 'Pin Bar (+)', dir: 'up', color: '#2dd4bf', position: 'belowBar', shape: 'circle' };
      } else if (rng > 0 && upperWick >= Math.max(body * 2, rng * 0.55) && lowerWick <= rng * 0.25) {
        counts.pinBear++;
        hit = { time: cur.time, index: i, code: 'PS', label: 'Pin Bar (-)', dir: 'down', color: '#fb923c', position: 'aboveBar', shape: 'circle' };
      } else if (cur.high <= prev.high && cur.low >= prev.low && rng > 0) {
        counts.inside++;
        hit = { time: cur.time, index: i, code: 'IB', label: 'Inside Bar', dir: 'flat', color: '#a78bfa', position: 'aboveBar', shape: 'square' };
      }

      if (hit) {
        markers.push({ time: hit.time, position: hit.position, color: hit.color, shape: hit.shape, text: hit.code });
        recent.push(hit);
      }
    }
    return {
      total: recent.length,
      counts,
      markers: markers.length > 80 ? markers.slice(-80) : markers,
      recent: recent.slice(-8).reverse()
    };
  }

  function runQuickBacktest(bars, opts = {}) {
    const strategy = ['ema_cross', 'rsi_reversion', 'asia_breakout', 'supertrend_trend', 'bb_mean_rev', 'macd_cross'].includes(opts?.strategy) ? opts.strategy : 'ema_cross';
    const direction = ['both', 'long', 'short'].includes(opts?.direction) ? opts.direction : 'both';
    const sameBarPolicy = ['pessimistic', 'optimistic', 'subbar'].includes(opts?.sameBarPolicy) ? opts.sameBarPolicy : 'pessimistic';
    const slMult = Math.max(0.5, Number(opts?.slMult) || 1.5);
    const tpMult = Math.max(0.5, Number(opts?.tpMult) || 2.5);
    const riskPctPerTrade = Math.max(0, Math.min(25, Number(opts?.riskPctPerTrade) || 0));
    const beAtR = Math.max(0, Number(opts?.beAtR) || 0);
    const trailMult = Math.max(0, Number(opts?.trailMult) || 0);
    const spread = Math.max(0, Number(opts?.spread) || 0);
    const commissionPct = Math.max(0, Number(opts?.commissionPct) || 0);
    const slippage = Math.max(0, Number(opts?.slippage) || 0);
    const subBars = Array.isArray(opts?.subBars) && opts.subBars.length ? opts.subBars : null;
    const resolveTradingDate = typeof opts?.getTradingDate === 'function' ? opts.getTradingDate : coreGetNyCloseTradingDate;
    const empty = {
      strategy,
      direction,
      sameBarPolicy,
      slMult,
      tpMult,
      riskPctPerTrade,
      beAtR,
      trailMult,
      spread,
      commissionPct,
      slippage,
      totalCostPct: 0,
      tradeCount: 0,
      wins: 0,
      losses: 0,
      winRatePct: 0,
      profitFactor: 0,
      totalReturnPct: 0,
      maxDrawdownPct: 0,
      maxDailyDdPct: 0,
      propDailyBreach: false,
      propMaxDdBreach: false,
      propPassed: false,
      blownUp: false,
      avgRMultiple: 0,
      equityCurve: [],
      tradeMarkers: [],
      trades: []
    };
    if (!Array.isArray(bars) || bars.length < 20) return empty;

    const ip = opts?.indParams || { emaFast: 20, emaSlow: 50, bbPeriod: 20, atrPeriod: 14, rsiPeriod: 14 };
    const emaFastP = Math.max(2, Math.min(200, Math.round(Number(ip.emaFast) || 20)));
    const emaSlowP = Math.max(5, Math.min(400, Math.round(Number(ip.emaSlow) || 50)));
    const bbPeriodP = Math.max(5, Math.min(200, Math.round(Number(ip.bbPeriod) || 20)));
    const atrPeriodP = Math.max(2, Math.min(100, Math.round(Number(ip.atrPeriod) || 14)));
    const rsiPeriodP = Math.max(2, Math.min(100, Math.round(Number(ip.rsiPeriod) || 14)));

    const atrMap = new Map(calculateATR(bars, atrPeriodP).map(p => [p.time, p.value]));
    const ema20Map = new Map(calculateEMA(bars, emaFastP).map(p => [p.time, p.value]));
    const ema50Map = new Map(calculateEMA(bars, emaSlowP).map(p => [p.time, p.value]));
    const rsiMap = new Map(calculateRSI(bars, rsiPeriodP).map(p => [p.time, p.value]));
    const stMap = strategy === 'supertrend_trend' ? new Map(calculateSuperTrend(bars, Math.min(20, atrPeriodP), 3).map(p => [p.time, p.trend])) : null;
    const bbRes = strategy === 'bb_mean_rev' ? calculateBollingerBands(bars, bbPeriodP, 2) : null;
    const bbUpperMap = bbRes ? new Map(bbRes.upper.map(p => [p.time, p.value])) : null;
    const bbLowerMap = bbRes ? new Map(bbRes.lower.map(p => [p.time, p.value])) : null;
    const macdRes = strategy === 'macd_cross' ? calculateMACD(bars, 12, 26, 9) : null;
    const macdLineMap = macdRes ? new Map(macdRes.macd.map(p => [p.time, p.value])) : null;
    const macdSigMap = macdRes ? new Map(macdRes.signal.map(p => [p.time, p.value])) : null;

    let estBarSec = Number(opts?.barSec) || 0;
    if (!estBarSec && bars.length >= 3) {
      const diffs = [];
      for (let k = 1; k < Math.min(bars.length, 30); k++) {
        const d = bars[k].time - bars[k - 1].time;
        if (d > 0) diffs.push(d);
      }
      diffs.sort((a, b) => a - b);
      estBarSec = diffs.length ? diffs[Math.floor(diffs.length / 2)] : 3600;
    }
    if (!(estBarSec > 0)) estBarSec = 3600;

    let subCursor = 0;
    const resolveBarExit = (cur, nextTime, p) => {
      const slHit = p.side === 1 ? (cur.low <= p.sl) : (cur.high >= p.sl);
      const tpHit = p.side === 1 ? (cur.high >= p.tp) : (cur.low <= p.tp);
      if (!slHit && !tpHit) return null;
      if (slHit && !tpHit) return { price: p.sl, reason: p.beMoved ? 'BE' : (p.trailed ? 'Trail' : 'SL'), time: cur.time };
      if (tpHit && !slHit) return { price: p.tp, reason: 'TP', time: cur.time };
      if (sameBarPolicy === 'optimistic') return { price: p.tp, reason: 'TP', time: cur.time };
      if (sameBarPolicy === 'subbar' && subBars) {
        const winEnd = nextTime > cur.time ? nextTime : (cur.time + estBarSec);
        while (subCursor < subBars.length && subBars[subCursor].time < cur.time) subCursor++;
        let j = subCursor;
        while (j < subBars.length && subBars[j].time < winEnd) {
          const sb = subBars[j];
          const sSl = p.side === 1 ? (sb.low <= p.sl) : (sb.high >= p.sl);
          const sTp = p.side === 1 ? (sb.high >= p.tp) : (sb.low <= p.tp);
          if (sSl) return { price: p.sl, reason: p.beMoved ? 'BE' : (p.trailed ? 'Trail' : 'SL'), time: cur.time };
          if (sTp) return { price: p.tp, reason: 'TP', time: cur.time };
          j++;
        }
      }
      return { price: p.sl, reason: p.beMoved ? 'BE' : (p.trailed ? 'Trail' : 'SL'), time: cur.time };
    };

    const halfFriction = (spread / 2) + slippage;
    const asiaRangeByDay = new Map();
    const asiaTradedDay = new Set();
    let pos = null;
    const trades = [];
    const tradeMarkers = [];
    let equity = 100;
    let peakEq = 100;
    let maxDdPct = 0;
    let maxDailyDdPct = 0;
    let curDayKey = '';
    let dayStartEq = 100;
    let dayMinEq = 100;
    let totalCostPct = 0;
    let blownUp = false;
    const equityCurve = [{ time: bars[0].time, equity: 100, drawdownPct: 0 }];

    const recordDayEquity = (ts, eqVal) => {
      const dk = isoUtc(ts).slice(0, 10);
      if (dk !== curDayKey) {
        curDayKey = dk;
        dayStartEq = eqVal;
        dayMinEq = eqVal;
      } else {
        if (eqVal < dayMinEq) dayMinEq = eqVal;
        if (dayStartEq > 0) {
          const dDd = ((dayStartEq - dayMinEq) / dayStartEq) * 100;
          if (dDd > maxDailyDdPct) maxDailyDdPct = dDd;
        }
      }
    };

    const closePos = (exitTime, rawExitPrice, reason) => {
      if (!pos) return;
      const effExit = pos.side === 1 ? (rawExitPrice - halfFriction) : (rawExitPrice + halfFriction);
      const rawMove = (effExit - pos.entryPrice) * pos.side;
      const rMult = pos.riskDist > 0 ? rawMove / pos.riskDist : 0;
      const roundTripCommPct = commissionPct * 2;
      let netPnlPct;
      let spreadSlipPct;
      if (riskPctPerTrade > 0) {
        netPnlPct = (rMult * riskPctPerTrade) - roundTripCommPct;
        spreadSlipPct = pos.riskDist > 0 ? ((halfFriction * 2) / pos.riskDist) * riskPctPerTrade : 0;
        equity = Math.max(0, equity * (1 + netPnlPct / 100));
        if (equity <= 0.01) {
          equity = 0;
          blownUp = true;
        }
      } else {
        const grossPnlPct = pos.entryPrice !== 0 ? (rawMove / Math.abs(pos.entryPrice)) * 100 : 0;
        netPnlPct = grossPnlPct - roundTripCommPct;
        spreadSlipPct = pos.entryPrice !== 0 ? ((halfFriction * 2) / Math.abs(pos.entryPrice)) * 100 : 0;
        equity = Math.max(0, equity * (1 + netPnlPct / 100));
        if (equity <= 0.01) {
          equity = 0;
          blownUp = true;
        }
      }
      totalCostPct += roundTripCommPct + spreadSlipPct;
      if (equity > peakEq) peakEq = equity;
      const dd = peakEq > 0 ? ((peakEq - equity) / peakEq) * 100 : 0;
      if (dd > maxDdPct) maxDdPct = dd;
      recordDayEquity(exitTime, equity);
      equityCurve.push({ time: exitTime, equity, drawdownPct: dd });
      tradeMarkers.push({
        time: pos.entryTime,
        position: pos.side === 1 ? 'belowBar' : 'aboveBar',
        color: pos.side === 1 ? '#22c55e' : '#ef4444',
        shape: pos.side === 1 ? 'arrowUp' : 'arrowDown',
        text: pos.side === 1 ? 'AL' : 'SAT'
      });
      tradeMarkers.push({
        time: exitTime,
        position: pos.side === 1 ? 'aboveBar' : 'belowBar',
        color: netPnlPct >= 0 ? '#e5b65c' : '#fb7185',
        shape: 'circle',
        text: reason
      });
      trades.push({
        side: pos.side === 1 ? 'LONG' : 'SHORT',
        entryTime: pos.entryTime,
        exitTime,
        entryPrice: pos.entryPrice,
        exitPrice: effExit,
        rMultiple: rMult,
        pnlPct: netPnlPct,
        reason
      });
      pos = null;
    };

    for (let i = 1; i < bars.length; i++) {
      if (blownUp) break;
      const prev = bars[i - 1];
      const cur = bars[i];
      const nextTime = (i + 1 < bars.length) ? bars[i + 1].time : (cur.time + estBarSec);
      const atr = atrMap.get(cur.time) || Math.max(1e-6, cur.high - cur.low);
      const dayKey = resolveTradingDate(cur.time);
      const hr = new Date(cur.time * 1000).getUTCHours();

      const curBarDay = isoUtc(cur.time).slice(0, 10);
      if (curBarDay !== curDayKey) recordDayEquity(cur.time, equity);

      if (hr >= 21 || hr < 7) {
        const ar = asiaRangeByDay.get(dayKey);
        if (!ar) asiaRangeByDay.set(dayKey, { high: cur.high, low: cur.low, bars: 1 });
        else {
          if (cur.high > ar.high) ar.high = cur.high;
          if (cur.low < ar.low) ar.low = cur.low;
          ar.bars += 1;
        }
      }

      if (pos) {
        const hit = resolveBarExit(cur, nextTime, pos);
        if (hit) {
          closePos(hit.time, hit.price, hit.reason);
        } else {
          if (beAtR > 0 && !pos.beMoved) {
            const favorable = pos.side === 1 ? (cur.high - pos.entryPrice) : (pos.entryPrice - cur.low);
            if (favorable >= pos.riskDist * beAtR) {
              if (pos.side === 1 && pos.sl < pos.entryPrice) {
                pos.sl = pos.entryPrice;
                pos.beMoved = true;
              } else if (pos.side === -1 && pos.sl > pos.entryPrice) {
                pos.sl = pos.entryPrice;
                pos.beMoved = true;
              }
            }
          }
          if (trailMult > 0) {
            const tDist = Math.max(1e-6, atr * trailMult);
            if (pos.side === 1) {
              const candSl = cur.close - tDist;
              if (candSl > pos.sl) { pos.sl = candSl; pos.trailed = true; }
            } else {
              const candSl = cur.close + tDist;
              if (candSl < pos.sl) { pos.sl = candSl; pos.trailed = true; }
            }
          }
        }
      }

      let signal = 0;
      if (strategy === 'ema_cross') {
        const pFast = ema20Map.get(prev.time);
        const pSlow = ema50Map.get(prev.time);
        const cFast = ema20Map.get(cur.time);
        const cSlow = ema50Map.get(cur.time);
        if (Number.isFinite(pFast) && Number.isFinite(pSlow) && Number.isFinite(cFast) && Number.isFinite(cSlow)) {
          if (pFast <= pSlow && cFast > cSlow) signal = 1;
          else if (pFast >= pSlow && cFast < cSlow) signal = -1;
        }
      } else if (strategy === 'rsi_reversion') {
        const pRsi = rsiMap.get(prev.time);
        const cRsi = rsiMap.get(cur.time);
        if (Number.isFinite(pRsi) && Number.isFinite(cRsi)) {
          if (pRsi <= 30 && cRsi > 30) signal = 1;
          else if (pRsi >= 70 && cRsi < 70) signal = -1;
        }
      } else if (strategy === 'asia_breakout') {
        if (hr >= 7 && hr < 20 && !asiaTradedDay.has(dayKey)) {
          const ar = asiaRangeByDay.get(dayKey);
          if (ar && ar.bars >= 2) {
            if (cur.close > ar.high) { signal = 1; asiaTradedDay.add(dayKey); }
            else if (cur.close < ar.low) { signal = -1; asiaTradedDay.add(dayKey); }
          }
        } else if (pos && hr >= 20) {
          closePos(cur.time, cur.close, 'NY Kapanış');
        }
      } else if (strategy === 'supertrend_trend' && stMap) {
        const pTr = stMap.get(prev.time);
        const cTr = stMap.get(cur.time);
        if (Number.isFinite(pTr) && Number.isFinite(cTr)) {
          if (pTr < 0 && cTr > 0) signal = 1;
          else if (pTr > 0 && cTr < 0) signal = -1;
        }
      } else if (strategy === 'bb_mean_rev' && bbLowerMap && bbUpperMap) {
        const pLow = bbLowerMap.get(prev.time);
        const cLow = bbLowerMap.get(cur.time);
        const pHigh = bbUpperMap.get(prev.time);
        const cHigh = bbUpperMap.get(cur.time);
        if (Number.isFinite(pLow) && Number.isFinite(cLow) && prev.close <= pLow && cur.close > cLow) signal = 1;
        else if (Number.isFinite(pHigh) && Number.isFinite(cHigh) && prev.close >= pHigh && cur.close < cHigh) signal = -1;
      } else if (strategy === 'macd_cross' && macdLineMap && macdSigMap) {
        const pM = macdLineMap.get(prev.time);
        const pS = macdSigMap.get(prev.time);
        const cM = macdLineMap.get(cur.time);
        const cS = macdSigMap.get(cur.time);
        if (Number.isFinite(pM) && Number.isFinite(pS) && Number.isFinite(cM) && Number.isFinite(cS)) {
          if (pM <= pS && cM > cS) signal = 1;
          else if (pM >= pS && cM < cS) signal = -1;
        }
      }

      if (signal !== 0 && !blownUp) {
        if (pos && pos.side !== signal) {
          closePos(cur.time, cur.close, 'Ters Sinyal');
        }
        const allowOpen = (direction === 'both') || (direction === 'long' && signal === 1) || (direction === 'short' && signal === -1);
        if (allowOpen && !pos && !blownUp && i < bars.length - 1) {
          const entryPx = signal === 1 ? (cur.close + halfFriction) : (cur.close - halfFriction);
          const riskDist = Math.max(1e-6, atr * slMult);
          const rewardDist = Math.max(1e-6, atr * tpMult);
          pos = {
            side: signal,
            entryTime: cur.time,
            entryPrice: entryPx,
            sl: signal === 1 ? entryPx - riskDist : entryPx + riskDist,
            tp: signal === 1 ? entryPx + rewardDist : entryPx - rewardDist,
            riskDist,
            beMoved: false,
            trailed: false
          };
        }
      }
    }
    if (pos && !blownUp) closePos(bars[bars.length - 1].time, bars[bars.length - 1].close, 'Dönem Sonu');

    let wins = 0;
    let losses = 0;
    let grossWin = 0;
    let grossLoss = 0;
    let sumR = 0;
    for (const t of trades) {
      sumR += t.rMultiple;
      if (t.pnlPct > 0) { wins++; grossWin += t.pnlPct; }
      else { losses++; grossLoss += Math.abs(t.pnlPct); }
    }
    const tradeCount = trades.length;
    const winRatePct = tradeCount ? (wins / tradeCount) * 100 : 0;
    const profitFactor = grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? 9.99 : 0);
    const totalReturnPct = equity - 100;
    const avgRMultiple = tradeCount ? sumR / tradeCount : 0;
    const propDailyBreach = maxDailyDdPct >= 5;
    const propMaxDdBreach = maxDdPct >= 10 || blownUp;
    const propPassed = tradeCount > 0 && !propDailyBreach && !propMaxDdBreach;
    return {
      strategy,
      direction,
      sameBarPolicy,
      slMult,
      tpMult,
      riskPctPerTrade,
      beAtR,
      trailMult,
      spread,
      commissionPct,
      slippage,
      totalCostPct,
      tradeCount,
      wins,
      losses,
      winRatePct,
      profitFactor,
      totalReturnPct,
      maxDrawdownPct: maxDdPct,
      maxDailyDdPct,
      propDailyBreach,
      propMaxDdBreach,
      propPassed,
      blownUp,
      avgRMultiple,
      equityCurve,
      tradeMarkers,
      trades
    };
  }

  function optimizeBacktestGrid(bars, baseOpts = {}, slGrid = [1, 1.5, 2], tpGrid = [1.5, 2.5, 3, 4]) {
    if (!Array.isArray(bars) || bars.length < 20) return [];
    const sls = Array.isArray(slGrid) && slGrid.length ? slGrid : [1, 1.5, 2];
    const tps = Array.isArray(tpGrid) && tpGrid.length ? tpGrid : [1.5, 2.5, 3, 4];
    const rows = [];
    for (const sl of sls) {
      for (const tp of tps) {
        const bt = runQuickBacktest(bars, { ...baseOpts, slMult: sl, tpMult: tp });
        rows.push({
          slMult: Number(sl),
          tpMult: Number(tp),
          totalReturnPct: bt.totalReturnPct,
          profitFactor: bt.profitFactor,
          maxDrawdownPct: bt.maxDrawdownPct,
          winRatePct: bt.winRatePct,
          tradeCount: bt.tradeCount,
          propPassed: bt.propPassed
        });
      }
    }
    return rows.sort((a, b) => (b.totalReturnPct - a.totalReturnPct) || (b.profitFactor - a.profitFactor));
  }

  function computeWalkForwardSplit(bars, opts = {}) {
    if (!Array.isArray(bars) || bars.length < 40) {
      return { available: false, isBars: 0, oosBars: 0, isMetrics: null, oosMetrics: null };
    }
    const splitIdx = Math.floor(bars.length * 0.7);
    const isSlice = bars.slice(0, splitIdx);
    const oosSlice = bars.slice(splitIdx);
    if (isSlice.length < 20 || oosSlice.length < 20) {
      return { available: false, isBars: isSlice.length, oosBars: oosSlice.length, isMetrics: null, oosMetrics: null };
    }
    return {
      available: true,
      isBars: isSlice.length,
      oosBars: oosSlice.length,
      splitTime: oosSlice[0]?.time || 0,
      isMetrics: runQuickBacktest(isSlice, opts),
      oosMetrics: runQuickBacktest(oosSlice, opts)
    };
  }

  function computeMonthlyReturnGrid(trades = []) {
    if (!Array.isArray(trades) || !trades.length) return [];
    const byMonth = new Map();
    for (const t of trades) {
      const ts = Number(t?.exitTime);
      if (!Number.isFinite(ts) || ts <= 0) continue;
      const mKey = isoUtc(ts).slice(0, 7);
      const cur = byMonth.get(mKey) || { monthKey: mKey, eq: 1, trades: 0 };
      cur.eq *= (1 + (Number(t.pnlPct) || 0) / 100);
      cur.trades += 1;
      byMonth.set(mKey, cur);
    }
    return Array.from(byMonth.values())
      .sort((a, b) => a.monthKey.localeCompare(b.monthKey))
      .map(x => ({ monthKey: x.monthKey, pnlPct: (x.eq - 1) * 100, trades: x.trades }));
  }

  globalScope.CFDCore = {
    formatVolumeValue,
    getPropJournalContractInfo,
    calculateEMA,
    calculateBollingerBands,
    calculateDailyVWAP,
    computeRulerMeasurement,
    computeFibonacciLevels,
    computeDynamicSubPaneLayout,
    findNearestBarTime,
    computeRiskRewardPlan,
    calculateATR,
    calculateRSI,
    evaluateMarketAlerts,
    calculateMACD,
    calculateStochastic,
    calculateSuperTrend,
    computeHtfOverlayLevels,
    computeMultiPairCorrelationMatrix,
    computeHeikinAshiBars,
    computeDailyKeyLevels,
    computeWeeklyAndPivotLevels,
    getReplayVisibleSlice,
    computeComparisonMetrics,
    computeSessionVolatilityBreakdown,
    computeDataQualityMetrics,
    computeWeekdayBreakdown,
    computeHourlyVolatilityBreakdown,
    detectCandlestickPatterns,
    runQuickBacktest,
    optimizeBacktestGrid,
    computeWalkForwardSplit,
    computeMonthlyReturnGrid
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
