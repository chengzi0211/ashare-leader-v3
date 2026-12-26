import test from "node:test";
import assert from "node:assert/strict";
import { chunkCodes } from "../worker/index.js";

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
