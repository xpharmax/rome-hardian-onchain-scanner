import assert from "node:assert/strict";
import test from "node:test";
import { scoreWalletSignals } from "../src/lib/wallet-score.ts";

test("lifetime activity prevents an active wallet from being graded as empty", () => {
  const score = scoreWalletSignals({ lifetimeOutgoing: 126, successfulTransactions: 0, activeDays: 0, spanDays: 0, uniqueContracts: 0, uniqueSelectors: 0, emittedLogs: 0, recencyDays: null, dominantPatternRatio: 0 });
  assert.equal(score.total, 25);
  assert.equal(score.grade, "E");
});

test("a truly empty wallet remains grade F", () => {
  const score = scoreWalletSignals({ lifetimeOutgoing: 0, successfulTransactions: 0, activeDays: 0, spanDays: 0, uniqueContracts: 0, uniqueSelectors: 0, emittedLogs: 0, recencyDays: null, dominantPatternRatio: 0 });
  assert.equal(score.total, 0);
  assert.equal(score.grade, "F");
});

test("highly repetitive recent activity receives the transparent penalty", () => {
  const score = scoreWalletSignals({ lifetimeOutgoing: 20, successfulTransactions: 20, activeDays: 3, spanDays: 10, uniqueContracts: 1, uniqueSelectors: 1, emittedLogs: 4, recencyDays: 1, dominantPatternRatio: 0.9 });
  assert.equal(score.farmingPenalty, 9);
  assert.equal(score.total, 52);
  assert.equal(score.grade, "D");
});
