import { get, put } from "@vercel/blob";
import { HADRIAN_EXPLORER, HADRIAN_RPC } from "@/lib/rome";
import { scoreWalletSignals } from "@/lib/wallet-score";

const INITIAL_SCAN_BLOCKS = 3000;
const BLOCK_BATCH_SIZE = 50;
const MAX_PARALLEL_BATCHES = 10;
const CACHE_TTL_MS = 5 * 60 * 1000;

type RpcTransaction = { hash: string; from: string; to: string | null; input?: string };
type RpcBlock = { number: string; timestamp: string; transactions: RpcTransaction[] };
type RpcReceipt = { status?: string; gasUsed?: string; logs?: { address: string; topics: string[] }[] };
type RpcReply<T> = { id: number; result?: T; error?: { message?: string } };

export type IndexedTransaction = {
  hash: string; from: string; to: string | null; direction: "in" | "out" | "self";
  timestamp: number; blockNumber: number; status: "success" | "failed" | "unknown";
  gasUsed: number; logCount: number; methodId: string; isContract: boolean;
};

type WalletIndex = { version: 1; address: string; fromBlock: number; toBlock: number; indexedAt: string; transactions: IndexedTransaction[] };

function hexToNumber(value?: string | null) {
  if (!value || !/^0x[0-9a-f]+$/i.test(value)) return 0;
  const parsed = Number.parseInt(value, 16);
  return Number.isSafeInteger(parsed) ? parsed : 0;
}

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const response = await fetch(HADRIAN_RPC, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }), cache: "no-store" });
  if (!response.ok) throw new Error(`Hadrian RPC returned HTTP ${response.status}`);
  const data = (await response.json()) as RpcReply<T>;
  if (data.error) throw new Error(data.error.message || "Hadrian RPC request failed");
  return data.result as T;
}

async function rpcBatch<T>(calls: { method: string; params: unknown[] }[]): Promise<(T | null)[]> {
  const response = await fetch(HADRIAN_RPC, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(calls.map((call, id) => ({ jsonrpc: "2.0", ...call, id }))), cache: "no-store" });
  if (!response.ok) throw new Error(`Hadrian RPC returned HTTP ${response.status}`);
  const replies = (await response.json()) as RpcReply<T>[];
  const byId = new Map(replies.map((reply) => [reply.id, reply]));
  return calls.map((_, id) => byId.get(id)?.result ?? null);
}

function indexPath(address: string) { return `wallet-index/v1/${address}.json`; }

async function readIndex(address: string): Promise<WalletIndex | null> {
  if (!process.env.BLOB_STORE_ID) return null;
  try {
    const result = await get(indexPath(address), { access: "private", useCache: false });
    if (!result || result.statusCode !== 200) return null;
    return JSON.parse(await new Response(result.stream).text()) as WalletIndex;
  } catch (error) {
    console.warn("wallet_index_read_failed", { address, message: error instanceof Error ? error.message : "unknown" });
    return null;
  }
}

async function writeIndex(index: WalletIndex) {
  if (!process.env.BLOB_STORE_ID) return false;
  try {
    await put(indexPath(index.address), JSON.stringify(index), { access: "private", contentType: "application/json", addRandomSuffix: false, allowOverwrite: true });
    return true;
  } catch (error) {
    console.warn("wallet_index_write_failed", { address: index.address, message: error instanceof Error ? error.message : "unknown" });
    return false;
  }
}

async function scanBlocks(address: string, fromBlock: number, toBlock: number) {
  if (fromBlock > toBlock) return [] as IndexedTransaction[];
  const starts: number[] = [];
  for (let start = fromBlock; start <= toBlock; start += BLOCK_BATCH_SIZE) starts.push(start);
  const blocks: RpcBlock[] = [];
  for (let offset = 0; offset < starts.length; offset += MAX_PARALLEL_BATCHES) {
    const wave = starts.slice(offset, offset + MAX_PARALLEL_BATCHES);
    const batches = await Promise.all(wave.map((start) => {
      const end = Math.min(toBlock, start + BLOCK_BATCH_SIZE - 1);
      return rpcBatch<RpcBlock>(Array.from({ length: end - start + 1 }, (_, index) => ({ method: "eth_getBlockByNumber", params: [`0x${(start + index).toString(16)}`, true] })));
    }));
    blocks.push(...batches.flat().filter((block): block is RpcBlock => Boolean(block)));
  }
  const observed = blocks.flatMap((block) => (block.transactions ?? []).filter((tx) => tx.from?.toLowerCase() === address || tx.to?.toLowerCase() === address).map((tx) => ({ tx, timestamp: hexToNumber(block.timestamp), blockNumber: hexToNumber(block.number) })));
  if (!observed.length) return [];
  const receipts = await rpcBatch<RpcReceipt>(observed.map(({ tx }) => ({ method: "eth_getTransactionReceipt", params: [tx.hash] })));
  const counterparties = [...new Set(observed.map(({ tx }) => tx.to?.toLowerCase()).filter((value): value is string => Boolean(value)))];
  const codes = counterparties.length ? await rpcBatch<string>(counterparties.map((account) => ({ method: "eth_getCode", params: [account, "latest"] }))) : [];
  const contractMap = new Map(counterparties.map((account, index) => [account, Boolean(codes[index] && codes[index] !== "0x")]));
  return observed.map(({ tx, timestamp, blockNumber }, index): IndexedTransaction => {
    const from = tx.from.toLowerCase(); const to = tx.to?.toLowerCase() ?? null; const receipt = receipts[index]; const input = tx.input ?? "0x";
    return { hash: tx.hash, from, to, direction: from === address && to === address ? "self" : from === address ? "out" : "in", timestamp, blockNumber, status: receipt?.status === "0x1" ? "success" : receipt?.status === "0x0" ? "failed" : "unknown", gasUsed: hexToNumber(receipt?.gasUsed), logCount: receipt?.logs?.length ?? 0, methodId: input.length >= 10 ? input.slice(0, 10) : "Transfer", isContract: to ? contractMap.get(to) ?? false : true };
  });
}

function buildResult(index: WalletIndex, lifetimeOutgoing: number, cacheStatus: "hit" | "refreshed" | "ephemeral") {
  const transactions = index.transactions; const successful = transactions.filter((tx) => tx.status !== "failed");
  const activeDays = new Set(successful.map((tx) => new Date(tx.timestamp * 1000).toISOString().slice(0, 10)));
  const contracts = new Set(successful.filter((tx) => tx.direction === "out" && tx.isContract && tx.to).map((tx) => tx.to as string));
  const selectors = new Set(successful.map((tx) => tx.methodId).filter((value) => value !== "Transfer"));
  const latestActivity = successful.reduce((max, tx) => Math.max(max, tx.timestamp), 0) || null;
  const earliestValue = successful.reduce((min, tx) => Math.min(min, tx.timestamp), Number.POSITIVE_INFINITY);
  const firstActivity = Number.isFinite(earliestValue) ? earliestValue : null;
  const spanDays = latestActivity && firstActivity ? Math.max(1, (latestActivity - firstActivity) / 86_400) : 0;
  const recencyDays = latestActivity ? Math.max(0, (Date.now() / 1000 - latestActivity) / 86_400) : null;
  const patterns = new Map<string, number>(); successful.forEach((tx) => { const key = `${tx.to ?? "creation"}:${tx.methodId}`; patterns.set(key, (patterns.get(key) ?? 0) + 1); });
  const dominant = Math.max(0, ...patterns.values());
  const score = scoreWalletSignals({ lifetimeOutgoing, successfulTransactions: successful.length, activeDays: activeDays.size, spanDays, uniqueContracts: contracts.size, uniqueSelectors: selectors.size, emittedLogs: successful.reduce((sum, tx) => sum + tx.logCount, 0), recencyDays, dominantPatternRatio: successful.length ? dominant / successful.length : 0 });
  const labels = [["volume", "Transaction activity", 25, "Verified lifetime outgoing transaction count, supplemented by successful indexed transactions."], ["consistency", "Active days & consistency", 25, "Distinct active days and the time between first and latest indexed activity."], ["diversity", "Contract diversity", 20, "Unique verified contract addresses called in indexed coverage."], ["complexity", "Interaction complexity", 20, "Distinct method selectors and emitted event logs in indexed coverage."], ["recency", "Recent activity", 10, "How recently a successful indexed transaction occurred."]] as const;
  const timeline = new Map<string, number>(); transactions.forEach((tx) => { const day = new Date(tx.timestamp * 1000).toISOString().slice(0, 10); timeline.set(day, (timeline.get(day) ?? 0) + 1); });
  const interactions = [...contracts].map((contract) => ({ contract, count: transactions.filter((tx) => tx.to === contract).length })).sort((a, b) => b.count - a.count).slice(0, 6);
  return {
    address: index.address, network: { name: "Rome Hadrian", chainId: 200010, explorerUrl: HADRIAN_EXPLORER },
    coverage: { type: "persistent-index", fromBlock: index.fromBlock, toBlock: index.toBlock, requestedBlocks: index.toBlock - index.fromBlock + 1, returnedBlocks: index.toBlock - index.fromBlock + 1, isCompleteHistory: index.fromBlock === 0, indexedAt: index.indexedAt, disclosure: index.fromBlock === 0 ? "RomeFlow has indexed this wallet from genesis through the displayed block." : `RomeFlow persistently indexes this wallet from block ${index.fromBlock.toLocaleString()} onward and adds new blocks on refresh. Hadrian RPC separately verifies ${lifetimeOutgoing.toLocaleString()} lifetime outgoing transactions; activity before the indexed start is not invented.` },
    cache: { status: cacheStatus, indexedAt: index.indexedAt },
    metrics: { transactions: transactions.length, successfulTransactions: successful.length, lifetimeOutgoing, incoming: transactions.filter((tx) => tx.direction === "in").length, outgoing: transactions.filter((tx) => tx.direction === "out").length, activeDays: activeDays.size, uniqueContracts: contracts.size, firstActivity, latestActivity },
    score: { total: score.total, grade: score.grade, farmingPenalty: score.farmingPenalty, breakdown: labels.map((item, index) => ({ key: item[0], label: item[1], score: Math.round(score.parts[index]), max: item[2], explanation: item[3] })) },
    timeline: [...timeline.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, count]) => ({ date, count })), interactions,
    transactions: [...transactions].sort((a, b) => b.blockNumber - a.blockNumber).slice(0, 12),
  };
}

export async function analyzeIndexedWallet(address: string) {
  const startedAt = Date.now();
  const [latestHex, nonceHex, existing] = await Promise.all([rpc<string>("eth_blockNumber", []), rpc<string>("eth_getTransactionCount", [address, "latest"]), readIndex(address)]);
  const latestBlock = hexToNumber(latestHex); const lifetimeOutgoing = hexToNumber(nonceHex);
  const isFresh = existing && Date.now() - Date.parse(existing.indexedAt) < CACHE_TTL_MS && latestBlock - existing.toBlock <= 10;
  if (existing && isFresh) { console.info("wallet_index_hit", { address, toBlock: existing.toBlock, durationMs: Date.now() - startedAt }); return buildResult(existing, lifetimeOutgoing, "hit"); }
  const fromBlock = existing ? existing.toBlock + 1 : Math.max(0, latestBlock - INITIAL_SCAN_BLOCKS + 1);
  const additions = await scanBlocks(address, fromBlock, latestBlock);
  const merged = new Map((existing?.transactions ?? []).map((tx) => [tx.hash, tx])); additions.forEach((tx) => merged.set(tx.hash, tx));
  const index: WalletIndex = { version: 1, address, fromBlock: existing?.fromBlock ?? fromBlock, toBlock: latestBlock, indexedAt: new Date().toISOString(), transactions: [...merged.values()] };
  const persisted = await writeIndex(index); const status = persisted ? "refreshed" : "ephemeral";
  console.info("wallet_index_refresh", { address, fromBlock, toBlock: latestBlock, additions: additions.length, persisted, durationMs: Date.now() - startedAt });
  return buildResult(index, lifetimeOutgoing, status);
}

export async function checkHadrianHealth() {
  const startedAt = Date.now(); const chainId = hexToNumber(await rpc<string>("eth_chainId", [])); const blockNumber = hexToNumber(await rpc<string>("eth_blockNumber", []));
  return { ok: chainId === 200010, chainId, blockNumber, storageConfigured: Boolean(process.env.BLOB_STORE_ID), latencyMs: Date.now() - startedAt };
}
