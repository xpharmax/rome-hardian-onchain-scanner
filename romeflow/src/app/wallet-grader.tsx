"use client";

import { useState, type FormEvent } from "react";
import { scoreWalletSignals } from "@/lib/wallet-score";

type WalletResult = {
  address: string;
  network: { name: string; chainId: number; explorerUrl: string };
  coverage: { fromBlock: number; toBlock: number; requestedBlocks: number; returnedBlocks: number; isCompleteHistory: boolean; disclosure: string };
  cache?: { status: "hit" | "refreshed" | "ephemeral"; indexedAt: string };
  metrics: { transactions: number; successfulTransactions: number; lifetimeOutgoing: number; incoming: number; outgoing: number; activeDays: number; uniqueContracts: number; firstActivity: number | null; latestActivity: number | null };
  score: { total: number; grade: string; farmingPenalty: number; breakdown: { key: string; label: string; score: number; max: number; explanation: string }[] };
  timeline: { date: string; count: number }[];
  interactions: { contract: string; count: number }[];
  transactions: { hash: string; to: string | null; direction: "in" | "out" | "self"; timestamp: number; blockNumber: number; status: "success" | "failed" | "unknown"; logCount: number; methodId: string }[];
};

const RPC_URL = "https://hadrian.testnet.romeprotocol.xyz/";
const EXPLORER_URL = "https://via-hadrian.testnet.romeprotocol.xyz/";
const SCAN_BLOCKS = 3000;

type BrowserTx = { hash: string; from: string; to: string | null; input?: string };
type BrowserBlock = { number: string; timestamp: string; transactions: BrowserTx[] };
type BrowserReceipt = { status?: string; logs?: unknown[] };

function hexNumber(value?: string | null) {
  return value && /^0x[0-9a-f]+$/i.test(value) ? Number.parseInt(value, 16) : 0;
}

async function browserRpc<T>(method: string, params: unknown[]): Promise<T> {
  const response = await fetch(RPC_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }) });
  if (!response.ok) throw new Error(`Hadrian returned HTTP ${response.status}`);
  const data = await response.json();
  if (data.error) throw new Error(data.error.message || "Hadrian RPC error");
  return data.result as T;
}

async function browserBatch<T>(calls: { method: string; params: unknown[] }[]): Promise<(T | null)[]> {
  const response = await fetch(RPC_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(calls.map((call, id) => ({ jsonrpc: "2.0", ...call, id }))) });
  if (!response.ok) throw new Error(`Hadrian returned HTTP ${response.status}`);
  const replies = await response.json() as { id: number; result?: T }[];
  const map = new Map(replies.map((reply) => [reply.id, reply.result ?? null]));
  return calls.map((_, id) => map.get(id) ?? null);
}

async function analyzeInBrowser(address: string): Promise<WalletResult> {
  const [latestHex, nonceHex] = await Promise.all([browserRpc<string>("eth_blockNumber", []), browserRpc<string>("eth_getTransactionCount", [address, "latest"])]);
  const latest = hexNumber(latestHex);
  const lifetimeOutgoing = hexNumber(nonceHex);
  const fromBlock = Math.max(0, latest - SCAN_BLOCKS + 1);
  const ranges = Array.from({ length: Math.ceil((latest - fromBlock + 1) / 50) }, (_, index) => fromBlock + index * 50);
  const blockBatches: (BrowserBlock | null)[][] = [];
  for (let offset = 0; offset < ranges.length; offset += 10) {
    const wave = ranges.slice(offset, offset + 10);
    blockBatches.push(...await Promise.all(wave.map((start) => {
      const end = Math.min(latest, start + 49);
      return browserBatch<BrowserBlock>(Array.from({ length: end - start + 1 }, (_, index) => ({ method: "eth_getBlockByNumber", params: [`0x${(start + index).toString(16)}`, true] })));
    })));
  }
  const blocks = blockBatches.flat().filter((block): block is BrowserBlock => Boolean(block));
  const wallet = address.toLowerCase();
  const observed = blocks.flatMap((block) => (block.transactions ?? []).filter((tx) => tx.from?.toLowerCase() === wallet || tx.to?.toLowerCase() === wallet).map((tx) => ({ tx, timestamp: hexNumber(block.timestamp), blockNumber: hexNumber(block.number) })));
  const receipts = observed.length ? await browserBatch<BrowserReceipt>(observed.map(({ tx }) => ({ method: "eth_getTransactionReceipt", params: [tx.hash] }))) : [];
  const counterparties = [...new Set(observed.map(({ tx }) => tx.to?.toLowerCase()).filter((value): value is string => Boolean(value)))];
  const codes = counterparties.length ? await browserBatch<string>(counterparties.map((account) => ({ method: "eth_getCode", params: [account, "latest"] }))) : [];
  const contractMap = new Map(counterparties.map((account, index) => [account, Boolean(codes[index] && codes[index] !== "0x")]));
  const transactions = observed.map(({ tx, timestamp, blockNumber }, index) => {
    const from = tx.from.toLowerCase(); const to = tx.to?.toLowerCase() ?? null; const receipt = receipts[index]; const input = tx.input ?? "0x";
    return { hash: tx.hash, to, direction: (from === wallet && to === wallet ? "self" : from === wallet ? "out" : "in") as "in" | "out" | "self", timestamp, blockNumber, status: (receipt?.status === "0x1" ? "success" : receipt?.status === "0x0" ? "failed" : "unknown") as "success" | "failed" | "unknown", logCount: receipt?.logs?.length ?? 0, methodId: input.length >= 10 ? input.slice(0, 10) : "Transfer", isContract: to ? contractMap.get(to) ?? false : true };
  });
  const successful = transactions.filter((tx) => tx.status !== "failed");
  const activeDays = new Set(successful.map((tx) => new Date(tx.timestamp * 1000).toISOString().slice(0, 10)));
  const contracts = new Set(successful.filter((tx) => tx.direction === "out" && tx.isContract).map((tx) => tx.to as string));
  const selectors = new Set(successful.map((tx) => tx.methodId).filter((value) => value !== "Transfer"));
  const latestActivity = successful.reduce((max, tx) => Math.max(max, tx.timestamp), 0) || null;
  const firstActivityValue = successful.reduce((min, tx) => Math.min(min, tx.timestamp), Number.POSITIVE_INFINITY);
  const firstActivity = Number.isFinite(firstActivityValue) ? firstActivityValue : null;
  const spanDays = latestActivity && firstActivity ? Math.max(1, (latestActivity - firstActivity) / 86400) : 0;
  const recencyDays = latestActivity ? Math.max(0, (Date.now() / 1000 - latestActivity) / 86400) : null;
  const patterns = new Map<string, number>(); successful.forEach((tx) => { const key = `${tx.to}:${tx.methodId}`; patterns.set(key, (patterns.get(key) ?? 0) + 1); });
  const dominant = Math.max(0, ...patterns.values());
  const { parts, farmingPenalty, total, grade } = scoreWalletSignals({ lifetimeOutgoing, successfulTransactions: successful.length, activeDays: activeDays.size, spanDays, uniqueContracts: contracts.size, uniqueSelectors: selectors.size, emittedLogs: successful.reduce((sum, tx) => sum + tx.logCount, 0), recencyDays, dominantPatternRatio: successful.length ? dominant / successful.length : 0 });
  const timelineMap = new Map<string, number>(); transactions.forEach((tx) => { const day = new Date(tx.timestamp * 1000).toISOString().slice(0, 10); timelineMap.set(day, (timelineMap.get(day) ?? 0) + 1); });
  const labels = [["volume", "Transaction activity", 25, "Successful transactions observed in the verified window."], ["consistency", "Active days & consistency", 25, "Distinct active days and the time between first and latest activity."], ["diversity", "Contract diversity", 20, "Unique verified contract addresses called by the wallet."], ["complexity", "Interaction complexity", 20, "Distinct method selectors and emitted event logs."], ["recency", "Recent activity", 10, "How recently an observed successful transaction occurred."]] as const;
  return { address: wallet, network: { name: "Rome Hadrian", chainId: 200010, explorerUrl: EXPLORER_URL }, coverage: { fromBlock, toBlock: latest, requestedBlocks: SCAN_BLOCKS, returnedBlocks: blocks.length, isCompleteHistory: false, disclosure: `Hadrian RPC verifies ${lifetimeOutgoing.toLocaleString()} lifetime outgoing transactions via the account nonce. Detailed activity metrics cover only the exact rolling block window shown here because the RPC has no indexed account-history method.` }, metrics: { transactions: transactions.length, successfulTransactions: successful.length, lifetimeOutgoing, incoming: transactions.filter((tx) => tx.direction === "in").length, outgoing: transactions.filter((tx) => tx.direction === "out").length, activeDays: activeDays.size, uniqueContracts: contracts.size, firstActivity, latestActivity }, score: { total, grade, farmingPenalty, breakdown: labels.map((item, index) => ({ key: item[0], label: item[1], score: Math.round(parts[index]), max: item[2], explanation: index === 0 ? "Verified lifetime outgoing transaction count, supplemented by successful transactions in the detailed window." : item[3] })) }, timeline: [...timelineMap.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, count]) => ({ date, count })), interactions: [...contracts].map((contract) => ({ contract, count: transactions.filter((tx) => tx.to === contract).length })).sort((a, b) => b.count - a.count).slice(0, 6), transactions: transactions.sort((a, b) => b.blockNumber - a.blockNumber).slice(0, 12) };
}

function short(value: string | null, start = 8, end = 6) {
  if (!value) return "Contract creation";
  return `${value.slice(0, start)}…${value.slice(-end)}`;
}

function date(value: number | null) {
  if (!value) return "Not observed";
  return new Date(value * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function Metric({ label, value, note }: { label: string; value: string | number; note: string }) {
  return <div className="metric-card"><p className="eyebrow">{label}</p><p className="mt-3 text-3xl font-semibold tracking-[-0.04em] text-white">{value}</p><p className="mt-2 text-xs leading-5 text-gray-500">{note}</p></div>;
}

function Gauge({ score, grade }: { score: number; grade: string }) {
  const degrees = Math.round((score / 100) * 180);
  return (
    <div className="relative mx-auto h-[152px] w-[280px] max-w-full overflow-hidden" aria-label={`Score ${score} out of 100, grade ${grade}`}>
      <div className="absolute left-1/2 top-5 h-[240px] w-[240px] -translate-x-1/2 rounded-full" style={{ background: `conic-gradient(from 270deg, #9f7aea 0deg ${degrees}deg, rgba(255,255,255,.07) ${degrees}deg 180deg, transparent 180deg 360deg)` }} />
      <div className="absolute left-1/2 top-[38px] h-[204px] w-[204px] -translate-x-1/2 rounded-full bg-[#0e0d19]" />
      <div className="absolute inset-x-0 top-[70px] text-center"><p className="text-6xl font-semibold tracking-[-0.07em] text-white">{score}</p><p className="mt-1 text-xs uppercase tracking-[0.22em] text-gray-500">out of 100</p></div>
    </div>
  );
}

export default function WalletGrader() {
  const [address, setAddress] = useState("");
  const [result, setResult] = useState<WalletResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState("Checking indexed cache…");
  const [error, setError] = useState("");

  async function analyze(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const clean = address.trim();
    setError("");
    if (!/^0x[a-fA-F0-9]{40}$/.test(clean)) {
      setError("Paste a valid EVM address: 0x followed by 40 hexadecimal characters.");
      return;
    }
    setLoading(true);
    setResult(null);
    setProgress("Checking indexed cache…");
    const updateTimer = window.setTimeout(() => setProgress("Updating Hadrian index…"), 1800);
    const receiptTimer = window.setTimeout(() => setProgress("Verifying receipts and contracts…"), 9000);
    try {
      const response = await fetch(`/api/hadrian/wallet?address=${encodeURIComponent(clean)}`, { cache: "no-store" });
      const data = (await response.json()) as WalletResult & { error?: string };
      if (!response.ok) throw new Error(data.error || "The wallet could not be analyzed.");
      setResult(data);
    } catch (serverReason) {
      setProgress("Server index unavailable—reading Hadrian directly…");
      try {
        setResult(await analyzeInBrowser(clean));
      } catch (browserReason) {
        setError(serverReason instanceof Error ? serverReason.message : browserReason instanceof Error ? browserReason.message : "Hadrian could not be reached. Try again.");
      }
    } finally {
      window.clearTimeout(updateTimer);
      window.clearTimeout(receiptTimer);
      setLoading(false);
    }
  }

  const maxTimeline = Math.max(1, ...(result?.timeline.map((item) => item.count) ?? [1]));

  return (
    <section id="wallet-grader" className="py-10 sm:py-14">
      <div className="mb-7 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div><div className="mb-4 flex flex-wrap items-center gap-2"><span className="pill pill-violet">Wallet intelligence</span><span className="pill">Hadrian · Chain 200010</span></div><h1 className="max-w-3xl text-4xl font-semibold leading-[1.05] tracking-[-0.04em] sm:text-6xl">See how your wallet is <span className="text-violet-300">showing up onchain.</span></h1><p className="mt-5 max-w-2xl text-base leading-7 text-gray-400">A transparent activity grade built from verifiable Hadrian data—not promises, guesses, or airdrop predictions.</p></div>
        <div className="flex items-center gap-3 text-xs text-gray-400"><span className="live-dot" /> Read-only analysis</div>
      </div>

      <div className="panel overflow-hidden">
        <div className="grid lg:grid-cols-[1.2fr_.8fr]">
          <div className="p-6 sm:p-9">
            <p className="eyebrow">Analyze any EVM wallet</p>
            <form onSubmit={analyze} className="mt-4"><div className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-black/30 p-2 sm:flex-row"><input value={address} onChange={(event) => setAddress(event.target.value)} aria-label="Hadrian wallet address" placeholder="Paste a 0x wallet address" spellCheck={false} autoComplete="off" className="min-w-0 flex-1 bg-transparent px-4 py-3 font-mono text-sm text-white outline-none placeholder:font-sans placeholder:text-gray-600" /><button className="primary-button" type="submit" disabled={loading}>{loading ? progress : "Grade wallet →"}</button></div>{error && <p role="alert" className="mt-4 rounded-xl border border-rose-400/20 bg-rose-400/10 p-4 text-sm text-rose-200">{error}</p>}</form>
            <div className="mt-5 grid gap-3 sm:grid-cols-3"><div className="mini-proof"><span>01</span><p>Reads Hadrian directly</p></div><div className="mini-proof"><span>02</span><p>Scores visible signals</p></div><div className="mini-proof"><span>03</span><p>Shows exact coverage</p></div></div>
          </div>
          <div className="border-t border-white/10 bg-white/[0.025] p-6 sm:p-9 lg:border-l lg:border-t-0">
            <div className="flex items-center justify-between gap-3"><p className="eyebrow">Observed activity score</p><span className="pill">{result ? `Grade ${result.score.grade}` : "Awaiting wallet"}</span></div>
            {loading ? <div className="mt-8 space-y-4" aria-live="polite"><div className="skeleton h-24 w-40" /><div className="skeleton h-2 w-full" /><div className="skeleton h-12 w-full" /></div> : result ? <><Gauge score={result.score.total} grade={result.score.grade} /><p className="mt-2 text-center text-sm text-gray-400">Grade <strong className="text-violet-200">{result.score.grade}</strong> within verified coverage</p></> : <><div className="mt-8 flex items-end gap-4"><span className="text-7xl font-semibold tracking-[-0.06em] text-white/15">—</span><span className="pb-2 text-sm text-gray-600">/ 100</span></div><div className="mt-5 h-2 rounded-full bg-white/[0.06]" /><p className="mt-5 text-sm leading-6 text-gray-500">Paste a wallet to calculate its volume, consistency, diversity, complexity, and recency.</p></>}
          </div>
        </div>
      </div>

      {result && <div className="mt-5 space-y-5" aria-live="polite">
        <div className="coverage-note"><div className="min-w-0 flex-1"><p className="eyebrow text-amber-200">Persistent verified index · transparent coverage</p><p className="mt-2 max-w-3xl text-sm leading-6 text-amber-50/70">{result.coverage.disclosure}</p></div><div className="shrink-0 text-left sm:text-right"><p className="whitespace-nowrap font-mono text-sm text-amber-100">#{result.coverage.fromBlock.toLocaleString()} → #{result.coverage.toBlock.toLocaleString()}</p><p className="mt-1 text-xs text-amber-100/50">{result.cache?.status === "hit" ? "Cached result" : result.cache?.status === "refreshed" ? "Index refreshed" : `${result.coverage.returnedBlocks.toLocaleString()} blocks verified`}</p></div></div>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"><Metric label="Lifetime outgoing" value={result.metrics.lifetimeOutgoing} note={`${result.metrics.transactions} detailed in current window`} /><Metric label="Active days in window" value={result.metrics.activeDays} note={`First observed: ${date(result.metrics.firstActivity)}`} /><Metric label="Contracts in window" value={result.metrics.uniqueContracts} note="Verified bytecode at latest block" /><Metric label="Latest in window" value={result.metrics.latestActivity ? new Date(result.metrics.latestActivity * 1000).toLocaleDateString() : "Outside window"} note={date(result.metrics.latestActivity)} /></div>
        <div className="grid gap-5 xl:grid-cols-[1.05fr_.95fr]">
          <div className="panel p-6 sm:p-8"><div className="flex items-start justify-between gap-4"><div><p className="eyebrow">Score breakdown</p><h2 className="mt-2 text-2xl font-semibold tracking-tight">Every point, explained.</h2></div>{result.score.farmingPenalty > 0 && <span className="pill border-rose-400/20 text-rose-200">−{result.score.farmingPenalty} repetition</span>}</div><div className="mt-7 space-y-6">{result.score.breakdown.map((item) => <div key={item.key}><div className="flex items-center justify-between gap-4"><p className="text-sm font-medium text-gray-200">{item.label}</p><p className="font-mono text-xs text-gray-400">{item.score} / {item.max}</p></div><div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/[0.06]"><div className="h-full rounded-full bg-gradient-to-r from-violet-600 to-violet-300" style={{ width: `${(item.score / item.max) * 100}%` }} /></div><p className="mt-2 text-xs leading-5 text-gray-500">{item.explanation}</p></div>)}</div></div>
          <div className="panel p-6 sm:p-8"><p className="eyebrow">Activity timeline</p><h2 className="mt-2 text-2xl font-semibold tracking-tight">Observed cadence.</h2>{result.timeline.length ? <div className="mt-8 flex h-44 items-end gap-2 border-b border-white/10 pb-3">{result.timeline.map((item) => <div key={item.date} className="group relative flex min-w-2 flex-1 items-end" title={`${item.date}: ${item.count} transactions`}><div className="w-full rounded-t-sm bg-violet-400/70 transition group-hover:bg-violet-300" style={{ height: `${Math.max(10, (item.count / maxTimeline) * 100)}%` }} /></div>)}</div> : <div className="empty-state mt-7"><p className="text-sm text-gray-300">No wallet transactions were observed.</p><p className="mt-2 text-xs leading-5 text-gray-500">That means this rolling window is empty—not that the wallet has never used Hadrian.</p></div>}<div className="mt-4 flex justify-between text-[10px] uppercase tracking-wider text-gray-600"><span>{result.timeline[0]?.date ?? "Window start"}</span><span>{result.timeline.at(-1)?.date ?? "Window end"}</span></div></div>
        </div>
        <div className="grid gap-5 xl:grid-cols-2">
          <div className="panel p-6 sm:p-8"><p className="eyebrow">Contract interactions</p><h2 className="mt-2 text-2xl font-semibold tracking-tight">Where this wallet showed up.</h2>{result.interactions.length ? <div className="mt-6 divide-y divide-white/[0.07]">{result.interactions.map((item, index) => <a key={item.contract} href={`${result.network.explorerUrl}address/${item.contract}`} target="_blank" rel="noreferrer" className="flex items-center justify-between gap-4 py-4 transition hover:text-violet-200"><div className="flex items-center gap-3"><span className="rank">{String(index + 1).padStart(2, "0")}</span><span className="font-mono text-sm">{short(item.contract, 10, 8)}</span></div><span className="text-xs text-gray-500">{item.count} call{item.count === 1 ? "" : "s"} ↗</span></a>)}</div> : <div className="empty-state mt-6"><p className="text-sm text-gray-300">No verified contract calls in this window.</p></div>}</div>
          <div className="panel p-6 sm:p-8"><p className="eyebrow">Recent observed transactions</p><h2 className="mt-2 text-2xl font-semibold tracking-tight">Receipts, not estimates.</h2>{result.transactions.length ? <div className="mt-6 divide-y divide-white/[0.07]">{result.transactions.slice(0, 6).map((tx) => <a key={tx.hash} href={`${result.network.explorerUrl}tx/${tx.hash}`} target="_blank" rel="noreferrer" className="flex items-center justify-between gap-3 py-4 transition hover:text-violet-200"><div className="min-w-0"><p className="truncate font-mono text-sm">{short(tx.hash, 10, 8)}</p><p className="mt-1 text-xs text-gray-600">Block #{tx.blockNumber.toLocaleString()} · {tx.methodId}</p></div><div className="text-right"><span className={`status ${tx.status}`}>{tx.status}</span><p className="mt-2 text-xs text-gray-500">{tx.direction} ↗</p></div></a>)}</div> : <div className="empty-state mt-6"><p className="text-sm text-gray-300">Nothing to list in the verified window.</p></div>}</div>
        </div>
        <details className="panel group p-6 sm:p-8"><summary className="flex cursor-pointer list-none items-center justify-between gap-4"><div><p className="eyebrow">Methodology</p><h2 className="mt-2 text-xl font-semibold">How the grade is calculated</h2></div><span className="text-violet-300 transition group-open:rotate-45">＋</span></summary><div className="mt-6 grid gap-4 text-sm leading-6 text-gray-400 md:grid-cols-2 lg:grid-cols-3"><p><strong className="text-gray-200">Activity · 25 pts</strong><br />Rewards successful observed transactions without letting raw volume dominate.</p><p><strong className="text-gray-200">Consistency · 25 pts</strong><br />Rewards distinct active days and sustained participation.</p><p><strong className="text-gray-200">Diversity · 20 pts</strong><br />Counts unique addresses with deployed bytecode.</p><p><strong className="text-gray-200">Complexity · 20 pts</strong><br />Uses method selectors and emitted logs as transparent signals.</p><p><strong className="text-gray-200">Recency · 10 pts</strong><br />Scores the latest successful observed activity.</p><p><strong className="text-gray-200">Repetition · up to −10</strong><br />Reduces rewards when one target and method dominate 80%+ of 10+ actions.</p></div><p className="mt-6 rounded-xl border border-white/10 bg-black/20 p-4 text-xs leading-5 text-gray-500">This is an activity-quality signal for the displayed block window. It is not financial advice, identity verification, Sybil detection, or an airdrop eligibility prediction.</p></details>
      </div>}
    </section>
  );
}
