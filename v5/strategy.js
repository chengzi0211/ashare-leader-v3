/**
 * V5 strategy foundation.
 * Pure functions only: callers must supply normalized, timestamped source data.
 * This module deliberately fails closed when required data is missing or stale.
 */
const DEFAULTS = Object.freeze({
  auctionPremiumMinPct: 2,
  auctionPremiumMaxPct: 6,
  maxCandidates: 3,
  maxLossBudget: 500,
  maxCapital: 100000,
  lotSize: 100,
  stopDistancePct: 3,
  feeSlippageReservePct: 0.5,
  minAuctionAmount: 0,
  maxDataAgeSeconds: 180,
  requireAuctionSnapshotAtOrAfter: "09:25:00",
  strategyWeights: {
    auction: 25, amount: 15, boardQuality: 20, sector: 15, turnover: 10, market: 15
  },
  provisionalThresholds: {
    oneToTwo: 70,
    twoToThree: 72,
    highLevel: 75
  }
});

const num = value => Number.isFinite(Number(value)) ? Number(value) : null;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

function validateCommon(row, config, nowMs) {
  const required = ["code", "strategy", "auctionPct", "auctionAmount", "lastPrice",
    "previousClose", "dataTimestamp", "dataComplete"];
  const missing = required.filter(k => row[k] === undefined || row[k] === null || row[k] === "");
  if (missing.length) return { ok: false, reason: "缺少必要字段：" + missing.join("、") };
  if (row.dataComplete !== true) return { ok: false, reason: "行情字段未完整确认" };
  const factorScoreKeys = ["auctionAmountScore", "boardQualityScore", "sectorScore", "turnoverScore", "marketEnvironmentScore"];
  const missingFactors = factorScoreKeys.filter(k => !Number.isFinite(row[k]) || row[k] < 0 || row[k] > 100);
  if (missingFactors.length) return { ok: false, reason: "评分因子缺失或越界：" + missingFactors.join("、") };
  const factorKeys = ["auctionAmount", "boardQuality", "sector", "turnover", "market"];
  if (!row.factorMeta || !row.tradeDate || !row.latestCompletedTradeDate) {
    return { ok: false, reason: "评分因子缺少数据元信息或交易日边界" };
  }
  for (const key of factorKeys) {
    const meta = row.factorMeta[key];
    if (!meta || typeof meta.source !== "string" || !meta.source ||
        typeof meta.retrievedAt !== "string" || typeof meta.asOfTradeDate !== "string") {
      return { ok: false, reason: "评分因子缺少来源、抓取时间或所属交易日：" + key };
    }
    const retrievedAt = Date.parse(meta.retrievedAt);
    if (!Number.isFinite(retrievedAt) || retrievedAt > nowMs + 30000 ||
        (nowMs - retrievedAt) / 1000 > config.maxDataAgeSeconds) {
      return { ok: false, reason: "评分因子接口抓取时间无效或过期：" + key };
    }
    if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(meta.asOfTradeDate)) {
      return { ok: false, reason: "评分因子所属交易日格式无效：" + key };
    }
    const expectedKind = key === "auctionAmount" || key === "turnover" ? "intraday" : "daily";
    if (meta.dataKind !== expectedKind) {
      return { ok: false, reason: "评分因子数据类型不符合盘前时点要求：" + key };
    }
    if (expectedKind === "daily" && meta.asOfTradeDate > row.latestCompletedTradeDate) {
      return { ok: false, reason: "行业/日线因子使用了盘前尚未完成的数据：" + key };
    }
    if (expectedKind === "intraday" && meta.asOfTradeDate !== row.tradeDate) {
      return { ok: false, reason: "竞价因子不属于当前交易日：" + key };
    }
  }
  const stamp = Date.parse(row.dataTimestamp);
  if (!Number.isFinite(stamp)) return { ok: false, reason: "行情时间戳无效" };
  if (stamp > nowMs + 30000) return { ok: false, reason: "行情时间戳晚于当前时间" };
  if ((nowMs - stamp) / 1000 > config.maxDataAgeSeconds) return { ok: false, reason: "竞价数据已过期" };
  if (String(row.snapshotTime || "") < config.requireAuctionSnapshotAtOrAfter) {
    return { ok: false, reason: "尚未取得09:25后的集合竞价快照" };
  }
  const pct = num(row.auctionPct);
  const amount = num(row.auctionAmount);
  const price = num(row.lastPrice);
  const prev = num(row.previousClose);
  if ([pct, amount, price, prev].some(v => v === null) || price <= 0 || prev <= 0 || amount <= 0) {
    return { ok: false, reason: "竞价价格、涨幅或成交额无效" };
  }
  if (pct < config.auctionPremiumMinPct || pct > 30) {
    return { ok: false, reason: "竞价涨幅低于基础下限或超过可核验涨停范围" };
  }
  const strongPreviousBoard = row.previousBoardType === "oneWord" || row.previousBoardType === "fastLowVolume";
  if (strongPreviousBoard && pct < 5) {
    return { ok: false, reason: "前一日一字板或缩量秒板，次日竞价必须达到5%强溢价" };
  }
  if (pct > config.auctionPremiumMaxPct && !(strongPreviousBoard && row.isLimitUpAtAuction === true)) {
    return { ok: false, reason: "竞价涨幅超过6%，仅前一日强板型且今日竞价接近涨停价可例外" };
  }
  if (amount < config.minAuctionAmount) return { ok: false, reason: "竞价成交额不足" };
  if (row.isST === true || row.suspended === true || row.riskWarning === true) {
    return { ok: false, reason: "ST、停牌或风险警示标的排除" };
  }
  if (row.isLimitUpAtAuction === true && row.auctionAmount <= 0) {
    return { ok: false, reason: "一字竞价缺少有效成交额" };
  }
  return { ok: true };
}

function strategyGate(row) {
  if (row.strategy === "oneToTwo") {
    if (row.previousLimitUp !== true) return "前一交易日不是涨停股";
    if (!["oneWord", "fastLowVolume", "weakBoard"].includes(row.previousBoardType)) {
      return "前一日涨停质量分类缺失或不支持";
    }
    if (!Number.isInteger(row.openedTimes) || row.openedTimes < 0) return "前一日开板次数缺失或格式异常";
    if (row.previousBoardType === "oneWord" && row.openedTimes !== 0) {
      return "前一日一字板分类与开板次数矛盾";
    }
    if (row.previousBoardType === "fastLowVolume" &&
        (!Number.isFinite(row.previousVolumeRatio) || row.previousVolumeRatio <= 0 || row.previousVolumeRatio > 0.8)) {
      return "缩量秒板缺少有效量比依据或量比超过0.8";
    }
    if (row.previousBoardType === "fastLowVolume" &&
        (typeof row.previousLimitUpTime !== "string" || !/^(?:0[0-9]):[0-5][0-9]$/.test(row.previousLimitUpTime) ||
         row.previousLimitUpTime > "09:35")) {
      return "缩量秒板缺少09:35前首次封板时间依据";
    }
    if (row.previousBoardType === "weakBoard" && row.openedTimes < 1) {
      return "烂板分类与开板次数不符";
    }
  } else if (row.strategy === "twoToThree") {
    if (!Number.isInteger(row.previousConsecutiveBoards) || row.previousConsecutiveBoards !== 2) return "前一日连板高度不是2板";
  } else if (row.strategy === "highLevel") {
    if (!Number.isInteger(row.previousConsecutiveBoards) ||
        row.previousConsecutiveBoards < 3) return "前一日连板高度不足3板";
  } else {
    return "未知策略类型";
  }
  return null;
}

function scoreRow(row, config) {
  const w = config.strategyWeights;
  const pct = Number(row.auctionPct);
  const auctionScore = clamp(100 - Math.abs(pct - 4) * 22, 0, 100);
  const amountScore = clamp(row.auctionAmountScore, 0, 100);
  const boardScore = clamp(row.boardQualityScore, 0, 100);
  const sectorScore = clamp(row.sectorScore, 0, 100);
  const turnoverScore = clamp(row.turnoverScore, 0, 100);
  const marketScore = clamp(row.marketEnvironmentScore, 0, 100);
  const values = { auction: auctionScore, amount: amountScore, boardQuality: boardScore,
    sector: sectorScore, turnover: turnoverScore, market: marketScore };
  const totalWeight = Object.values(w).reduce((a, b) => a + b, 0);
  const score = Object.entries(w).reduce((sum, [key, weight]) => sum + values[key] * weight, 0) / totalWeight;
  return { score: Math.round(score * 10) / 10, components: values };
}

function sizeByRisk(price, config, lotSize = config.lotSize) {
  const stop = Math.round(price * (1 - config.stopDistancePct / 100) * 100) / 100;
  const grossRiskPerShare = price - stop;
  const reserve = price * config.feeSlippageReservePct / 100;
  const riskPerShare = grossRiskPerShare + reserve;
  if (!(riskPerShare > 0)) return { shares: 0, stopPrice: stop, estimatedRisk: 0 };
  const riskShares = Math.floor(config.maxLossBudget / riskPerShare / lotSize) * lotSize;
  const capitalShares = Math.floor(config.maxCapital / price / lotSize) * lotSize;
  const shares = Math.min(riskShares, capitalShares);
  return {
    shares,
    stopPrice: stop,
    estimatedRisk: Math.round(shares * riskPerShare * 100) / 100,
    riskPerShare: Math.round(riskPerShare * 10000) / 10000
  };
}

export function screenCandidates(rows, options = {}) {
  const config = { ...DEFAULTS, ...options,
    strategyWeights: { ...DEFAULTS.strategyWeights, ...(options.strategyWeights || {}) },
    provisionalThresholds: { ...DEFAULTS.provisionalThresholds, ...(options.provisionalThresholds || {}) }
  };
  const nowMs = options.nowMs ?? Date.now();
  const accepted = [];
  const rejected = [];
  for (const row of rows || []) {
    const common = validateCommon(row, config, nowMs);
    const gate = common.ok ? strategyGate(row) : common.reason;
    if (gate) {
      rejected.push({ code: row.code || "UNKNOWN", strategy: row.strategy || "UNKNOWN", reason: gate });
      continue;
    }
    const { score, components } = scoreRow(row, config);
    const threshold = config.provisionalThresholds[row.strategy];
    if (!Number.isFinite(threshold) || score < threshold) {
      rejected.push({ code: row.code, strategy: row.strategy, reason: "综合评分未达到策略门槛", score });
      continue;
    }
    const lotSize = String(row.code).startsWith("688") ? 200 : config.lotSize;
    const risk = sizeByRisk(Number(row.lastPrice), config, lotSize);
    if (risk.shares < lotSize || risk.estimatedRisk > config.maxLossBudget) {
      rejected.push({ code: row.code, strategy: row.strategy, reason: "按风险预算无法买入至少一手" });
      continue;
    }
    accepted.push({
      code: row.code, name: row.name || "", strategy: row.strategy,
      score, scoreComponents: components, auctionPct: Number(row.auctionPct),
      auctionAmount: Number(row.auctionAmount), referencePrice: Number(row.lastPrice),
      stopPrice: risk.stopPrice, suggestedShares: risk.shares,
      estimatedRisk: risk.estimatedRisk,
      previousBoardType: row.previousBoardType || null,
      explanation: row.explanation || "规则与评分均通过，仍需人工复核盘口及公告"
    });
  }
  accepted.sort((a, b) => b.score - a.score || b.auctionAmount - a.auctionAmount);
  return {
    status: accepted.length ? "候选待人工复核" : "无合格标的，空仓",
    candidates: accepted.slice(0, config.maxCandidates),
    rejected,
    rules: {
      auctionPremiumRangePct: [config.auctionPremiumMinPct, config.auctionPremiumMaxPct],
      maxCandidates: config.maxCandidates,
      maxLossBudget: config.maxLossBudget,
      thresholdsAreProvisional: true
    },
    disclaimer: "理论风险预算不等于最大实际亏损；跳空、涨跌停、滑点、费用和流动性可能导致超出预算。该结果不是自动买入指令。"
  };
}

export { DEFAULTS };
