/**
 * Point-in-time factor helpers for V5.
 * All prices and ratios must already be normalized by the provider adapter.
 * This module does not fetch data and never substitutes missing values.
 */

const finite = value => typeof value === "number" && Number.isFinite(value);

function percentileScores(items, valueOf) {
  if (!Array.isArray(items) || items.length < 2) {
    throw new Error("横截面至少需要2个有效样本");
  }
  const values = items.map(item => valueOf(item));
  if (values.some(value => !finite(value))) {
    throw new Error("横截面因子存在缺失或非数字值");
  }
  const sorted = [...values].sort((a, b) => a - b);
  return items.map((item, index) => {
    const value = values[index];
    let first = sorted.findIndex(v => v === value);
    let last = sorted.lastIndexOf(value);
    const rank = (first + last) / 2;
    return { ...item, score: Math.round((rank / (sorted.length - 1)) * 1000) / 10 };
  });
}

/**
 * Scores auction amount and auction-stage turnover within the same 09:25
 * candidate universe. auction_turnover_pct is NOT full-session turnover.
 */
export function scoreAuctionCrossSection(rows) {
  if (!Array.isArray(rows) || rows.length < 2) {
    throw new Error("竞价横截面样本不足，至少需要2只股票");
  }
  const seen = new Set();
  for (const row of rows) {
    if (!row || typeof row.code !== "string" || !row.code || seen.has(row.code)) {
      throw new Error("竞价横截面股票代码缺失或重复");
    }
    seen.add(row.code);
    if (!finite(row.auctionAmount) || row.auctionAmount <= 0) {
      throw new Error("竞价成交额缺失或无效");
    }
    if (!finite(row.auctionTurnoverPct) || row.auctionTurnoverPct < 0) {
      throw new Error("竞价换手率缺失或无效");
    }
  }
  const amount = percentileScores(rows, row => row.auctionAmount);
  const turnover = percentileScores(rows, row => row.auctionTurnoverPct);
  const byCode = new Map(turnover.map(row => [row.code, row.score]));
  return amount.map(row => ({
    code: row.code,
    auctionAmountScore: row.score,
    turnoverScore: byCode.get(row.code),
    turnoverMetric: "auction_turnover_pct",
    universeSize: rows.length
  }));
}

function cleanBars(bars, asOfTradeDate) {
  if (!Array.isArray(bars)) throw new Error("历史日K缺失");
  const valid = bars.filter(bar =>
    bar && typeof bar.tradeDate === "string" &&
    bar.tradeDate <= asOfTradeDate &&
    finite(bar.close) && bar.close > 0
  ).sort((a, b) => a.tradeDate.localeCompare(b.tradeDate));
  const unique = new Map();
  for (const bar of valid) unique.set(bar.tradeDate, bar);
  return [...unique.values()];
}

function returnPct(bars, sessions) {
  if (bars.length < sessions + 1) return null;
  const latest = bars[bars.length - 1].close;
  const prior = bars[bars.length - 1 - sessions].close;
  return (latest / prior - 1) * 100;
}

/**
 * Computes industry 5/20-session excess returns vs a broad-market benchmark.
 * Every series must have a bar on the requested asOfTradeDate. The caller must
 * pass the previous completed session for a 09:25 run, never today's close.
 */
export function computeSectorStrength({ sectors, benchmarkBars, asOfTradeDate }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOfTradeDate || "")) {
    throw new Error("行业强度 asOfTradeDate 格式无效");
  }
  if (!Array.isArray(sectors) || sectors.length < 2) {
    throw new Error("行业横截面至少需要2个行业");
  }
  const benchmark = cleanBars(benchmarkBars, asOfTradeDate);
  if (benchmark.at(-1)?.tradeDate !== asOfTradeDate) {
    throw new Error("宽基指数缺少指定交易日的完整日K");
  }
  const benchmark5 = returnPct(benchmark, 5);
  const benchmark20 = returnPct(benchmark, 20);
  if (benchmark5 === null || benchmark20 === null) {
    throw new Error("宽基指数历史日K不足，无法计算5日/20日相对强度");
  }

  const raw = sectors.map(sector => {
    if (!sector || typeof sector.code !== "string" || !sector.code) {
      throw new Error("行业代码缺失");
    }
    const bars = cleanBars(sector.bars, asOfTradeDate);
    if (bars.at(-1)?.tradeDate !== asOfTradeDate) {
      throw new Error("行业 " + sector.code + " 缺少指定交易日的完整日K");
    }
    const r5 = returnPct(bars, 5);
    const r20 = returnPct(bars, 20);
    if (r5 === null || r20 === null) {
      throw new Error("行业 " + sector.code + " 历史日K不足");
    }
    return {
      code: sector.code,
      return5dPct: r5,
      return20dPct: r20,
      excess5dPct: r5 - benchmark5,
      excess20dPct: r20 - benchmark20
    };
  });
  const rank5 = percentileScores(raw, row => row.excess5dPct);
  const rank20 = percentileScores(raw, row => row.excess20dPct);
  const rank20ByCode = new Map(rank20.map(row => [row.code, row.score]));
  return rank5.map(row => ({
    ...row,
    sectorScore: Math.round((row.score * 0.5 + rank20ByCode.get(row.code) * 0.5) * 10) / 10,
    asOfTradeDate,
    benchmark: { return5dPct: benchmark5, return20dPct: benchmark20 }
  }));
}

/**
 * retrievedAt describes when the API response was obtained.
 * asOfTradeDate describes the newest completed exchange session represented.
 * Old daily bars are valid when retrieved recently and not newer than the
 * permitted point-in-time cutoff.
 */
export function validateFactorMeta(meta, {
  nowMs,
  maxRetrievalAgeSeconds = 180,
  latestAllowedTradeDate
} = {}) {
  if (!meta || typeof meta !== "object" ||
      typeof meta.retrievedAt !== "string" ||
      typeof meta.asOfTradeDate !== "string" ||
      typeof meta.source !== "string" || !meta.source) {
    return { ok: false, reason: "因子元数据缺少来源、抓取时间或数据所属交易日" };
  }
  const retrievedAt = Date.parse(meta.retrievedAt);
  if (!Number.isFinite(retrievedAt) || !finite(nowMs) ||
      retrievedAt > nowMs + 30000 ||
      (nowMs - retrievedAt) / 1000 > maxRetrievalAgeSeconds) {
    return { ok: false, reason: "因子接口抓取时间无效或过期" };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(meta.asOfTradeDate) ||
      !latestAllowedTradeDate ||
      meta.asOfTradeDate > latestAllowedTradeDate) {
    return { ok: false, reason: "因子数据所属交易日超出允许的盘前信息边界" };
  }
  return { ok: true };
}
