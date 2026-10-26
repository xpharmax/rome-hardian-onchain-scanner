import { HADRIAN_EXPLORER, HADRIAN_RPC } from "@/lib/rome";
import { connection } from "next/server";

const SCAN_BLOCKS = 750;
const BLOCK_BATCH_SIZE = 50;

type RpcTransaction = {
  hash: string;
  from: string;
  to: string | null;
  input?: string;
  value?: string;
  blockNumber?: string;
  transactionIndex?: string;
};

type RpcBlock = {
  number: string;
  timestamp: string;
  transactions: RpcTransaction[];
};

type RpcReceipt = {
  status?: string;
  gasUsed?: string;
  logs?: { address: string; topics: string[] }[];
};

type RpcReply<T> = { id: number; result?: T; error?: { message?: string } };

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const response = await fetch(HADRIAN_RPC, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
    cache: "no-store",
  });

  if (!response.ok) throw new Error(`Hadrian RPC returned HTTP ${response.status}`);
  const data = (await response.json()) as RpcReply<T>;
  if (data.error) throw new Error(data.error.message || "Hadrian RPC request failed");
  return data.result as T;
}

async function rpcBatch<T>(calls: { method: string; params: unknown[] }[]): Promise<(T | null)[]> {
  const response = await fetch(HADRIAN_RPC, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(calls.map((call, id) => ({ jsonrpc: "2.0", ...call, id }))),
    cache: "no-store",
  });

  if (!response.ok) throw new Error(`Hadrian RPC returned HTTP ${response.status}`);
  const replies = (await response.json()) as RpcReply<T>[];
  const byId = new Map(replies.map((reply) => [reply.id, reply]));
  return calls.map((_, id) => byId.get(id)?.result ?? null);
}

function hexToNumber(value?: string | null) {
  if (!value || !/^0x[0-9a-f]+$/i.test(value)) return 0;
  const number = Number.parseInt(value, 16);
  return Number.isSafeInteger(number) ? number : 0;
}

function scoreWallet(transactions: EnrichedTransaction[]) {
  const successful = transactions.filter((tx) => tx.status !== "failed");
  const activeDays = new Set(successful.map((tx) => new Date(tx.timestamp * 1000).toISOString().slice(0, 10)));
  const contracts = new Set(successful.filter((tx) => tx.direction === "out" && tx.isContract).map((tx) => tx.to));
  const selectors = new Set(successful.map((tx) => tx.methodId).filter((value) => value !== "Transfer"));
  const logEvents = successful.reduce((sum, tx) => sum + tx.logCount, 0);
  const latest = successful.reduce((max, tx) => Math.max(max, tx.timestamp), 0);
  const earliest = successful.reduce((min, tx) => Math.min(min, tx.timestamp), Number.POSITIVE_INFINITY);
  const now = Math.floor(Date.now() / 1000);
  const spanDays = successful.length ? Math.max(1, (latest - earliest) / 86_400) : 0;
  const recencyDays = latest ? Math.max(0, (now - latest) / 86_400) : null;

  const volume = Math.min(25, successful.length * 2.5);
  const consistency = Math.min(25, activeDays.size * 4 + Math.min(5, spanDays / 3));
  const diversity = Math.min(20, contracts.size * 4);
  const complexity = Math.min(20, selectors.size * 3 + Math.min(8, logEvents));
  const recency = recencyDays === null ? 0 : recencyDays <= 1 ? 10 : recencyDays <= 7 ? 7 : recencyDays <= 30 ? 4 : 1;

  const patterns = new Map<string, number>();
  successful.forEach((tx) => {
    const key = `${tx.to ?? "creation"}:${tx.methodId}`;
    patterns.set(key, (patterns.get(key) ?? 0) + 1);
  });
  const dominant = Math.max(0, ...patterns.values());
  const repetitionRatio = successful.length ? dominant / successful.length : 0;
  const farmingPenalty = successful.length >= 10 && repetitionRatio >= 0.8 ? Math.min(10, Math.round(repetitionRatio * 10)) : 0;
  const total = Math.max(0, Math.min(100, Math.round(volume + consistency + diversity + complexity + recency - farmingPenalty)));
  const grade = total >= 85 ? "A" : total >= 70 ? "B" : total >= 55 ? "C" : total >= 40 ? "D" : total >= 25 ? "E" : "F";

  return {
    total,
    grade,
    breakdown: [
      { key: "volume", label: "Transaction activity", score: Math.round(volume), max: 25, explanation: "Successful transactions observed in the verified window." },
      { key: "consistency", label: "Active days & consistency", score: Math.round(consistency), max: 25, explanation: "Distinct active days and the time between first and latest activity." },
      { key: "diversity", label: "Contract diversity", score: Math.round(diversity), max: 20, explanation: "Unique verified contract addresses called by the wallet." },
      { key: "complexity", label: "Interaction complexity", score: Math.round(complexity), max: 20, explanation: "Distinct method selectors and emitted event logs." },
      { key: "recency", label: "Recent activity", score: Math.round(recency), max: 10, explanation: "How recently an observed successful transaction occurred." },
    ],
    farmingPenalty,
    activeDays: activeDays.size,
    uniqueContracts: contracts.size,
    latestActivity: latest || null,
    firstActivity: Number.isFinite(earliest) ? earliest : null,
  };
}

type EnrichedTransaction = {
  hash: string;
  from: string;
  to: string | null;
  direction: "in" | "out" | "self";
  timestamp: number;
  blockNumber: number;
  status: "success" | "failed" | "unknown";
  gasUsed: number;
  logCount: number;
  methodId: string;
  isContract: boolean;
};

export async function GET(request: Request) {
  await connection();
  try {
    const address = new URL(request.url).searchParams.get("address")?.trim().toLowerCase();
    if (!address || !/^0x[a-f0-9]{40}$/.test(address)) {
      return Response.json({ error: "Enter a valid 20-byte EVM wallet address." }, { status: 400 });
    }

    const latestHex = await rpc<string>("eth_blockNumber", []);
    const latestBlock = hexToNumber(latestHex);
    const fromBlock = Math.max(0, latestBlock - SCAN_BLOCKS + 1);
    const blocks: RpcBlock[] = [];

    for (let start = fromBlock; start <= latestBlock; start += BLOCK_BATCH_SIZE) {
      const end = Math.min(latestBlock, start + BLOCK_BATCH_SIZE - 1);
      const calls = Array.from({ length: end - start + 1 }, (_, index) => ({
        method: "eth_getBlockByNumber",
        params: [`0x${(start + index).toString(16)}`, true],
      }));
      const batch = await rpcBatch<RpcBlock>(calls);
      blocks.push(...batch.filter((block): block is RpcBlock => Boolean(block)));
    }

    const observed = blocks.flatMap((block) =>
      (block.transactions ?? [])
        .filter((tx) => tx.from?.toLowerCase() === address || tx.to?.toLowerCase() === address)
        .map((tx) => ({ tx, timestamp: hexToNumber(block.timestamp), blockNumber: hexToNumber(block.number) })),
    );

    const receiptReplies = observed.length
      ? await rpcBatch<RpcReceipt>(observed.map(({ tx }) => ({ method: "eth_getTransactionReceipt", params: [tx.hash] })))
      : [];
    const counterparties = [...new Set(observed.map(({ tx }) => tx.to?.toLowerCase()).filter((value): value is string => Boolean(value)))];
    const codeReplies = counterparties.length
      ? await rpcBatch<string>(counterparties.map((account) => ({ method: "eth_getCode", params: [account, "latest"] })))
      : [];
    const contractMap = new Map(counterparties.map((account, index) => [account, Boolean(codeReplies[index] && codeReplies[index] !== "0x")]));

    const transactions: EnrichedTransaction[] = observed.map(({ tx, timestamp, blockNumber }, index) => {
      const from = tx.from.toLowerCase();
      const to = tx.to?.toLowerCase() ?? null;
      const receipt = receiptReplies[index];
      const input = tx.input ?? "0x";
      return {
        hash: tx.hash,
        from,
        to,
        direction: from === address && to === address ? "self" : from === address ? "out" : "in",
        timestamp,
        blockNumber,
        status: receipt?.status === "0x1" ? "success" : receipt?.status === "0x0" ? "failed" : "unknown",
        gasUsed: hexToNumber(receipt?.gasUsed),
        logCount: receipt?.logs?.length ?? 0,
        methodId: input.length >= 10 ? input.slice(0, 10) : "Transfer",
        isContract: to ? contractMap.get(to) ?? false : true,
      };
    });

    const score = scoreWallet(transactions);
    const byDay = new Map<string, number>();
    transactions.forEach((tx) => {
      const day = new Date(tx.timestamp * 1000).toISOString().slice(0, 10);
      byDay.set(day, (byDay.get(day) ?? 0) + 1);
    });
    const interactions = [...new Set(transactions.filter((tx) => tx.isContract && tx.to).map((tx) => tx.to as string))]
      .map((contract) => ({ contract, count: transactions.filter((tx) => tx.to === contract).length }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 6);

    return Response.json({
      address,
      network: { name: "Rome Hadrian", chainId: 200010, explorerUrl: HADRIAN_EXPLORER },
      coverage: {
        type: "rolling-window",
        fromBlock,
        toBlock: latestBlock,
        requestedBlocks: SCAN_BLOCKS,
        returnedBlocks: blocks.length,
        isCompleteHistory: false,
        disclosure: "Hadrian's public RPC does not expose an indexed account-history method. This score covers only the exact rolling block window shown here; it is not a lifetime wallet score.",
      },
      metrics: {
        transactions: transactions.length,
        successfulTransactions: transactions.filter((tx) => tx.status === "success").length,
        incoming: transactions.filter((tx) => tx.direction === "in").length,
        outgoing: transactions.filter((tx) => tx.direction === "out").length,
        activeDays: score.activeDays,
        uniqueContracts: score.uniqueContracts,
        firstActivity: score.firstActivity,
        latestActivity: score.latestActivity,
      },
      score: { total: score.total, grade: score.grade, breakdown: score.breakdown, farmingPenalty: score.farmingPenalty },
      timeline: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, count]) => ({ date, count })),
      interactions,
      transactions: transactions.sort((a, b) => b.blockNumber - a.blockNumber).slice(0, 12),
    });
  } catch (error) {
    console.error("Hadrian wallet analysis failed", error);
    return Response.json(
      { error: error instanceof Error ? error.message : "Unable to analyze this wallet on Hadrian." },
      { status: 502 },
    );
  }
}
