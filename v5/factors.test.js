import test from "node:test";
import assert from "node:assert/strict";
import { scoreAuctionCrossSection, computeSectorStrength, validateFactorMeta } from "./factors.js";

test("ranks auction amount and auction-stage turnover independently", () => {
  const result = scoreAuctionCrossSection([
    { code: "A", auctionAmount: 100, auctionTurnoverPct: 1 },
    { code: "B", auctionAmount: 300, auctionTurnoverPct: 3 },
    { code: "C", auctionAmount: 200, auctionTurnoverPct: 2 }
  ]);
  assert.deepEqual(result.map(row => row.code), ["A", "B", "C"]);
  assert.deepEqual(result.map(row => row.auctionAmountScore), [0, 100, 50]);
  assert.deepEqual(result.map(row => row.turnoverScore), [0, 100, 50]);
  assert.equal(result[0].turnoverMetric, "auction_turnover_pct");
});

test("rejects an undersized auction cross-section instead of inventing a rank", () => {
  assert.throws(() => scoreAuctionCrossSection([
    { code: "A", auctionAmount: 100, auctionTurnoverPct: 1 }
  ]), /至少需要2只/);
});

test("rejects duplicate symbols and missing auction turnover", () => {
  assert.throws(() => scoreAuctionCrossSection([
    { code: "A", auctionAmount: 100, auctionTurnoverPct: 1 },
    { code: "A", auctionAmount: 200, auctionTurnoverPct: 2 }
  ]), /重复/);
  assert.throws(() => scoreAuctionCrossSection([
    { code: "A", auctionAmount: 100, auctionTurnoverPct: 1 },
    { code: "B", auctionAmount: 200 }
  ]), /竞价换手率/);
});

function bars(asOf = "2026-12-25", growth = 0.01) {
  const dates = [];
  const start = new Date("2026-11-26T00:00:00Z");
  for (let i = 0; i <= 20; i++) {
    const date = new Date(start.getTime() + i * 86400000).toISOString().slice(0, 10);
    dates.push({ tradeDate: date, close: 100 * (1 + growth) ** i });
  }
  dates[dates.length - 1].tradeDate = asOf;
  return dates;
}

test("computes sector excess strength only from completed as-of daily bars", () => {
  const benchmarkBars = bars("2026-12-25", 0.001);
  const result = computeSectorStrength({
    asOfTradeDate: "2026-12-25",
    benchmarkBars,
    sectors: [
      { code: "IND-A", bars: bars("2026-12-25", 0.004) },
      { code: "IND-B", bars: bars("2026-12-25", 0.002) }
    ]
  });
  assert.equal(result.length, 2);
  assert.ok(result[0].sectorScore >= result[1].sectorScore);
  assert.equal(result[0].asOfTradeDate, "2026-12-25");
});

test("rejects today's or otherwise mismatched industry bars", () => {
  assert.throws(() => computeSectorStrength({
    asOfTradeDate: "2026-12-25",
    benchmarkBars: bars("2026-12-25"),
    sectors: [
      { code: "IND-A", bars: bars("2026-12-26") },
      { code: "IND-B", bars: bars("2026-12-25") }
    ]
  }), /缺少指定交易日/);
});

test("retrieval freshness is independent of the historical bar date", () => {
  const valid = validateFactorMeta({
    source: "ths-index-historical",
    retrievedAt: "2026-12-28T01:24:30.000Z",
    asOfTradeDate: "2026-12-25"
  }, {
    nowMs: Date.parse("2026-12-28T01:25:00.000Z"),
    latestAllowedTradeDate: "2026-12-25"
  });
  assert.equal(valid.ok, true);
  const stale = validateFactorMeta({
    source: "ths-index-historical",
    retrievedAt: "2026-12-28T01:00:00.000Z",
    asOfTradeDate: "2026-12-25"
  }, {
    nowMs: Date.parse("2026-12-28T01:25:00.000Z"),
    latestAllowedTradeDate: "2026-12-25"
  });
  assert.equal(stale.ok, false);
});

test("rejects factor data newer than the permitted pre-open cutoff", () => {
  const result = validateFactorMeta({
    source: "ths-index-historical",
    retrievedAt: "2026-12-28T01:24:30.000Z",
    asOfTradeDate: "2026-12-28"
  }, {
    nowMs: Date.parse("2026-12-28T01:25:00.000Z"),
    latestAllowedTradeDate: "2026-12-25"
  });
  assert.equal(result.ok, false);
});
