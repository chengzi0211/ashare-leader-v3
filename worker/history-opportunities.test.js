import test from "node:test";
import assert from "node:assert/strict";
import {
  validateAvailableDates, validateOpportunityPage, collectHistoricalOpportunities,
  loadHistoricalAuctionOpportunities
} from "./history-opportunities.js";

const event = (code = "600000.SH", ts = 1790000000000) => ({
  thscode: code, warn_type: "AUCTION", warn_timestamp: ts,
  bid_change_ratio: 0.035, bid_amount: 1000000
});
const page = (items, n, hasNext, total, size = 2) => ({
  mode: "history", trade_date: "2026-12-25", timestamp: 1790001000000,
  item: items, pagination: { page: n, size, total, has_next: hasNext }
});

test("validates sorted historical auction date coverage", () => {
  assert.deepEqual(validateAvailableDates({
    timestamp: 1790001000000, source_updated_at: 1790000000000,
    dates: ["2026-12-24", "2026-12-25"], latest_date: "2026-12-25"
  }).dates, ["2026-12-24", "2026-12-25"]);
  assert.throws(() => validateAvailableDates({
    timestamp: 1790001000000, dates: ["2026-12-25", "2026-12-24"], latest_date: "2026-12-25"
  }));
});

test("validates history mode, requested date, pagination and decimal ratio", () => {
  assert.equal(validateOpportunityPage(page([event()], 1, false, 1),
    "2026-12-25", 1, 2).item[0].bid_change_ratio, 0.035);
  assert.throws(() => validateOpportunityPage(
    {...page([event()], 1, false, 1), mode: "real_time"},
    "2026-12-25", 1, 2));
  assert.throws(() => validateOpportunityPage(
    page([{...event(), bid_change_ratio: "3.5%"}], 1, false, 1),
    "2026-12-25", 1, 2));
});

test("collects every page and marks the dataset as opportunity events only", async () => {
  const result = await collectHistoricalOpportunities(async (_date, n) =>
    n === 1 ? page([event()], 1, true, 2) : page([event("000001.SZ", 1790000000001)], 2, false, 2),
  "2026-12-25", {pageSize: 2});
  assert.equal(result.total, 2);
  assert.equal(result.completeness, "opportunity_events_only");
});

test("fails closed on duplicate events, inconsistent totals and truncated pagination", async () => {
  await assert.rejects(() => collectHistoricalOpportunities(async () =>
    page([event()], 1, false, 2), "2026-12-25", {pageSize: 2}));
  await assert.rejects(() => collectHistoricalOpportunities(async (_d, n) =>
    page([event()], n, true, null), "2026-12-25", {pageSize: 2, maxPages: 2}));
});

test("enforces the provider's documented maximum page size", async () => {
  await assert.rejects(() => collectHistoricalOpportunities(
    async () => {}, "2026-12-25", { pageSize: 21 }
  ));
});


test("rejects impossible calendar dates and missing availability timestamps", () => {
  assert.throws(() => validateAvailableDates({
    timestamp: 1790001000000, dates: ["2026-02-30"], latest_date: "2026-02-30"
  }));
  assert.throws(() => validateAvailableDates({
    dates: ["2026-12-25"], latest_date: "2026-12-25"
  }));
});

test("loads only dates advertised by the provider and sends documented query parameters", async () => {
  const calls = [];
  const result = await loadHistoricalAuctionOpportunities(async (path, params) => {
    calls.push({path, params});
    if (path.endsWith("auction-opportunity-dates")) return {
      timestamp: 1790001000000, source_updated_at: null,
      dates: ["2026-12-25"], latest_date: "2026-12-25"
    };
    return page([event()], 1, false, 1, params.size);
  }, "2026-12-25");
  assert.equal(result.dataset.total, 1);
  assert.equal(result.dataset.completeness, "opportunity_events_only");
  assert.equal(calls[1].params.size, 20);
  assert.equal(calls[1].params.exclude_st, true);
  await assert.rejects(() => loadHistoricalAuctionOpportunities(async () => ({
    timestamp: 1790001000000, source_updated_at: null,
    dates: ["2026-12-25"], latest_date: "2026-12-25"
  }), "2026-12-24"), RangeError);
});
