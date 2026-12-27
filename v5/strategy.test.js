import test from "node:test";
import assert from "node:assert/strict";
import { screenCandidates } from "./strategy.js";

const now = Date.parse("2026-12-28T01:25:00.000Z");
const base = {
  code: "600000.SH", name: "测试样本", strategy: "oneToTwo",
  auctionPct: 4, auctionAmount: 50000000, lastPrice: 10, previousClose: 9.615,
  dataTimestamp: "2026-12-28T01:24:30.000Z", snapshotTime: "09:25:00",
  dataComplete: true, previousLimitUp: true, previousBoardType: "weakBoard",
  openedTimes: 3, previousVolumeRatio: 1.2,
  auctionAmountScore: 95, boardQualityScore: 95, sectorScore: 95,
  turnoverScore: 95, marketEnvironmentScore: 95,
  tradeDate: "2026-12-28", latestCompletedTradeDate: "2026-12-25",
  factorMeta: Object.fromEntries(["auctionAmount", "boardQuality", "sector", "turnover", "market"].map(key => [key, {
    source: "test-fixture", retrievedAt: "2026-12-28T01:24:30.000Z",
    asOfTradeDate: key === "auctionAmount" || key === "turnover" ? "2026-12-28" : "2026-12-25",
    dataKind: key === "auctionAmount" || key === "turnover" ? "intraday" : "daily"
  }]))
};

test("accepts complete in-range candidate and respects max loss budget", () => {
  const result = screenCandidates([base], { nowMs: now });
  assert.equal(result.candidates.length, 1);
  assert.ok(result.candidates[0].estimatedRisk <= 500);
  assert.equal(result.candidates[0].suggestedShares % 100, 0);
});

test("fails closed when auction data is stale", () => {
  const result = screenCandidates([{ ...base, dataTimestamp: "2026-12-28T01:00:00.000Z" }], { nowMs: now });
  assert.equal(result.candidates.length, 0);
  assert.match(result.rejected[0].reason, /过期/);
});

test("enforces 2%-6% auction premium", () => {
  const result = screenCandidates([{ ...base, auctionPct: 6.1 }], { nowMs: now });
  assert.equal(result.candidates.length, 0);
  assert.match(result.rejected[0].reason, /超过6%/);
});

test("requires previous-day limit-up evidence for one-to-two", () => {
  const result = screenCandidates([{ ...base, previousLimitUp: false }], { nowMs: now });
  assert.equal(result.candidates.length, 0);
});

test("never returns more than three candidates", () => {
  const rows = [0,1,2,3,4].map(i => ({ ...base, code: `60000${i}.SH` }));
  const result = screenCandidates(rows, { nowMs: now });
  assert.ok(result.candidates.length <= 3);
});

test("rejects high-level candidate when prior board count is missing", () => {
  const row = { ...base, strategy: "highLevel", previousConsecutiveBoards: undefined };
  const result = screenCandidates([row], { nowMs: now });
  assert.equal(result.candidates.length, 0);
  assert.match(result.rejected[0].reason, /连板高度不足/);
});

test("rejects one-word classification if the prior session opened", () => {
  const row = { ...base, auctionPct: 5, previousBoardType: "oneWord", openedTimes: 1 };
  const result = screenCandidates([row], { nowMs: now });
  assert.equal(result.candidates.length, 0);
  assert.match(result.rejected[0].reason, /一字板分类/);
});


test("fails closed when a required V5 factor score is missing", () => {
  const row = { ...base, sectorScore: undefined };
  const result = screenCandidates([row], { nowMs: now });
  assert.equal(result.candidates.length, 0);
  assert.match(result.rejected[0].reason, /评分因子缺失/);
});

test("fails closed when a factor retrieval timestamp is stale", () => {
  const row = { ...base, factorMeta: { ...base.factorMeta, sector: { ...base.factorMeta.sector, retrievedAt: "2026-12-28T01:00:00.000Z" } } };
  const result = screenCandidates([row], { nowMs: now });
  assert.equal(result.candidates.length, 0);
  assert.match(result.rejected[0].reason, /过期/);
});

test("requires 5 percent premium after one-word or fast low-volume boards", () => {
  const row = { ...base, auctionPct: 4.9, previousBoardType: "oneWord", openedTimes: 0 };
  const result = screenCandidates([row], { nowMs: now });
  assert.equal(result.candidates.length, 0);
  assert.match(result.rejected[0].reason, /5%强溢价/);
});

test("requires the documented fast-board time and volume evidence", () => {
  const row = { ...base, previousBoardType: "fastLowVolume", previousVolumeRatio: 0.7, previousLimitUpTime: "09:36", openedTimes: 0, auctionPct: 5.2 };
  const result = screenCandidates([row], { nowMs: now });
  assert.equal(result.candidates.length, 0);
  assert.match(result.rejected[0].reason, /缩量秒板缺少09:35前/);
});

test("uses 200-share minimum lots for STAR Market candidates", () => {
  const row = { ...base, code: "688001.SH", lastPrice: 40 };
  const result = screenCandidates([row], { nowMs: now });
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].suggestedShares % 200, 0);
});


test("allows above-6-percent auction only for a strong prior board confirmed at limit-up", () => {
  const row = { ...base, auctionPct: 9.8, previousBoardType: "oneWord", openedTimes: 0, isLimitUpAtAuction: true };
  const accepted = screenCandidates([row], { nowMs: now });
  assert.equal(accepted.candidates.length, 1);
  const rejected = screenCandidates([{ ...row, isLimitUpAtAuction: false }], { nowMs: now });
  assert.equal(rejected.candidates.length, 0);
  assert.match(rejected.rejected[0].reason, /超过6%/);
});


test("rejects null prior-day open count instead of treating it as zero", () => {
  const row = { ...base, auctionPct: 5, previousBoardType: "oneWord", openedTimes: null };
  const result = screenCandidates([row], { nowMs: now });
  assert.equal(result.candidates.length, 0);
  assert.match(result.rejected[0].reason, /开板次数缺失/);
});

test("rejects null or string previous board count", () => {
  for (const value of [null, "2"]) {
    const result = screenCandidates([{ ...base, strategy: "twoToThree", previousConsecutiveBoards: value }], { nowMs: now });
    assert.equal(result.candidates.length, 0);
    assert.match(result.rejected[0].reason, /连板高度不是2板/);
  }
});

test("accepts freshly retrieved prior-session sector bars without treating the bar date as stale", () => {
  const row = { ...base, factorMeta: { ...base.factorMeta,
    sector: { ...base.factorMeta.sector, asOfTradeDate: "2026-12-25", dataKind: "daily" }
  } };
  const result = screenCandidates([row], { nowMs: now });
  assert.equal(result.candidates.length, 1);
});

test("rejects sector data from the current unfinished session", () => {
  const row = { ...base, factorMeta: { ...base.factorMeta,
    sector: { ...base.factorMeta.sector, asOfTradeDate: "2026-12-28" }
  } };
  const result = screenCandidates([row], { nowMs: now });
  assert.equal(result.candidates.length, 0);
  assert.match(result.rejected[0].reason, /尚未完成/);
});

test("rejects missing source metadata even when a numeric score exists", () => {
  const row = { ...base, factorMeta: { ...base.factorMeta, sector: undefined } };
  const result = screenCandidates([row], { nowMs: now });
  assert.equal(result.candidates.length, 0);
  assert.match(result.rejected[0].reason, /缺少来源/);
});
