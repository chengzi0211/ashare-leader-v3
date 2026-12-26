import test from "node:test";
import assert from "node:assert/strict";
import { chunkCodes, classifyPreviousBoard, isKnownOneToTwoBoardType } from "../worker/index.js";

test("chunkCodes covers all unique symbols in batches of at most ten", () => {
  const input = Array.from({ length: 23 }, (_, i) => `60000${i}.SH`);
  input.splice(4, 0, input[2]);
  const chunks = chunkCodes(input);
  assert.deepEqual(chunks.map(batch => batch.length), [10, 10, 3]);
  assert.equal(chunks.flat().length, 23);
  assert.equal(new Set(chunks.flat()).size, 23);
  assert.deepEqual(chunks.flat(), [...new Set(input)]);
});

test("chunkCodes handles empty input and custom batch sizes", () => {
  assert.deepEqual(chunkCodes([]), []);
  assert.deepEqual(chunkCodes(["A", "B", "C"], 2), [["A", "B"], ["C"]]);
});

test("chunkCodes rejects invalid batch sizes", () => {
  assert.throws(() => chunkCodes(["A"], 0), TypeError);
  assert.throws(() => chunkCodes("A", 10), TypeError);
});

test("classifies a one-word board from equal OHLC prices", () => {
  assert.equal(classifyPreviousBoard({
    open: 10, high: 10, low: 10, close: 10, openTimes: 0
  }), "oneWord");
});

test("classifies a rotten board before considering fast-board heuristics", () => {
  assert.equal(classifyPreviousBoard({
    open: 10, high: 11, low: 9.8, close: 10.8,
    openTimes: 2, limitUpTime: "09:30", volumeRatio5: 0.4
  }), "weakBoard");
});

test("classifies a provisional fast low-volume board only with both early seal and low volume", () => {
  assert.equal(classifyPreviousBoard({
    open: 10, high: 11, low: 10, close: 11,
    openTimes: 0, limitUpTime: "09:31", volumeRatio5: 0.75
  }), "fastLowVolume");
  assert.equal(classifyPreviousBoard({
    open: 10, high: 11, low: 10, close: 11,
    openTimes: 0, limitUpTime: "09:45", volumeRatio5: 0.75
  }), "unclassified");
  assert.equal(classifyPreviousBoard({
    open: 10, high: 11, low: 10, close: 11,
    openTimes: 0, limitUpTime: "09:31", volumeRatio5: 0.95
  }), "unclassified");
});

test("does not call contradictory one-word metadata a one-word board", () => {
  assert.equal(classifyPreviousBoard({
    open: 10, high: 10, low: 10, close: 10, openTimes: 1
  }), "unclassified");
});

test("chunkCodes rejects malformed symbols instead of silently dropping them", () => {
  assert.throws(() => chunkCodes(["600000.SH", ""]), TypeError);
  assert.throws(() => chunkCodes(["600000.SH", null]), TypeError);
});

test("missing open count cannot qualify a board pattern", () => {
  assert.equal(classifyPreviousBoard({
    open: 10, high: 10, low: 10, close: 10, openTimes: null
  }), "unclassified");
});


test("one-to-two requires a positively classified prior board", () => {
  assert.equal(isKnownOneToTwoBoardType("oneWord"), true);
  assert.equal(isKnownOneToTwoBoardType("fastLowVolume"), true);
  assert.equal(isKnownOneToTwoBoardType("weakBoard"), true);
  assert.equal(isKnownOneToTwoBoardType("unclassified"), false);
  assert.equal(isKnownOneToTwoBoardType(null), false);
});
