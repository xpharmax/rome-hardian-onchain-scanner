import assert from "node:assert/strict";
import test from "node:test";

const base = process.env.LIVE_BASE_URL?.replace(/\/$/, "");
const wallet = "0xfcdb54a0a135dd3257cd36260e7aed6bff131a8d";
const hash = "0x3f570f41666a66a09ac0c2ef7c3cd7131dfd8b86ec6d63e2ccb80cdaf9c0d5d4";
const block = 515333635;

async function json(path, timeout = 30_000) {
  const response = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(timeout) });
  const body = await response.json();
  assert.equal(response.ok, true, `${path} returned ${response.status}: ${JSON.stringify(body)}`);
  return body;
}

test("production health connects to Hadrian and durable storage", { skip: !base }, async () => {
  const body = await json("/api/health");
  assert.equal(body.status, "healthy");
  assert.equal(body.chainId, 200010);
  assert.equal(body.storageConfigured, true);
});

test("block explorer returns a known Hadrian transaction", { skip: !base }, async () => {
  const body = await json(`/api/hadrian/recent?block=${block}`);
  assert.equal(body.blockNumber, block);
  assert.equal(body.transactions.some((tx) => tx.hash === hash), true);
});

test("transaction inspector returns receipt and event logs", { skip: !base }, async () => {
  const body = await json(`/api/hadrian/transaction?hash=${hash}`);
  assert.equal(body.found, true);
  assert.equal(body.status, "success");
  assert.ok(body.logs.length > 0);
});

test("wallet analyzer returns a verified score and coverage", { skip: !base, timeout: 240_000 }, async () => {
  const body = await json(`/api/hadrian/wallet?address=${wallet}`, 230_000);
  assert.equal(body.address, wallet);
  assert.ok(body.metrics.lifetimeOutgoing > 0);
  assert.ok(body.score.total > 0);
  assert.equal(body.coverage.isCompleteHistory, false);
});
