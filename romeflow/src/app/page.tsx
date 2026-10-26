
"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import WalletGrader from "./wallet-grader";

type NetworkData = {
  connected: boolean;
  name?: string;
  chainId?: number | string;
  error?: string;
};

type EventLog = {
  index?: number | null;
  logIndex?: number | null;
  address: string | null;
  topics: string[];
  data: string;
  removed?: boolean;
  decoded?: {
    name: string;
    kind: string;
    contractAddress: string;
    from: string;
    to: string;
    valueRaw: string;
    note: string;
  } | null;
};

type TransactionData = {
  found: boolean;
  hash?: string;
  from?: string;
  to?: string | null;
  value?: string;
  valueWei?: number | null;
  blockNumber?: number | null;
  transactionIndex?: number | null;
  gasLimit?: number | null;
  gasPriceWei?: number | null;
  gasUsed?: number | null;
  status?: string;
  contractAddress?: string | null;
  logCount?: number;
  logs?: EventLog[];
  message?: string;
  error?: string;
};

type RecentTransaction = {
  hash: string;
  from: string;
  to: string | null;
  valueWei: number | null;
  gasLimit: number | null;
  gasPriceWei: number | null;
  transactionIndex: number | null;
};

type RecentBlockData = {
  connected?: boolean;
  blockNumber?: number | null;
  blockHash?: string;
  parentHash?: string;
  timestamp?: number | null;
  transactionCount?: number;
  transactions?: RecentTransaction[];
  error?: string;
};

const explorerUrl = "https://via-hadrian.testnet.romeprotocol.xyz/";
const rpcUrl = "https://hadrian.testnet.romeprotocol.xyz/";
const transferTopic = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

async function browserRpc<T>(method: string, params: unknown[]): Promise<T> {
  const response = await fetch(rpcUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }) });
  if (!response.ok) throw new Error(`Hadrian returned HTTP ${response.status}`);
  const data = await response.json();
  if (data.error) throw new Error(data.error.message || "Hadrian RPC error");
  return data.result as T;
}

function hexNumber(value?: string | null) {
  if (!value || !/^0x[0-9a-f]+$/i.test(value)) return null;
  const parsed = Number.parseInt(value, 16);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

type RpcTx = { hash: string; from: string; to: string | null; value: string; gas?: string; gasPrice?: string; blockNumber?: string | null; transactionIndex?: string | null };
type RpcLog = { address: string; topics: string[]; data: string; logIndex?: string; removed?: boolean };

async function loadBlockDirect(blockNumber?: string): Promise<RecentBlockData> {
  const tag = blockNumber === undefined ? "latest" : `0x${Number(blockNumber).toString(16)}`;
  const block = await browserRpc<{ number: string; hash: string; parentHash: string; timestamp: string; transactions: RpcTx[] } | null>("eth_getBlockByNumber", [tag, true]);
  if (!block) throw new Error("Block not found on Hadrian.");
  const transactions = (block.transactions ?? []).map((tx) => ({ hash: tx.hash, from: tx.from, to: tx.to, valueWei: hexNumber(tx.value), gasLimit: hexNumber(tx.gas), gasPriceWei: hexNumber(tx.gasPrice), transactionIndex: hexNumber(tx.transactionIndex) }));
  return { connected: true, blockNumber: hexNumber(block.number), blockHash: block.hash, parentHash: block.parentHash, timestamp: hexNumber(block.timestamp), transactionCount: transactions.length, transactions };
}

function decodeTransfer(log: RpcLog) {
  if (log.topics?.[0]?.toLowerCase() !== transferTopic || log.topics.length !== 3 || !/^0x[0-9a-f]+$/i.test(log.data)) return null;
  const fromTopic = log.topics[1]; const toTopic = log.topics[2];
  if (!/^0x[0-9a-f]{64}$/i.test(fromTopic) || !/^0x[0-9a-f]{64}$/i.test(toTopic)) return null;
  return { name: "Transfer event (possible ERC-20)", kind: "transfer", contractAddress: log.address, from: `0x${fromTopic.slice(-40)}`, to: `0x${toTopic.slice(-40)}`, valueRaw: BigInt(log.data).toString(), note: "Raw amount only. Token decimals and contract type have not been verified; ERC-721 can share this event signature." };
}

async function inspectTransactionDirect(hash: string): Promise<TransactionData> {
  const tx = await browserRpc<RpcTx | null>("eth_getTransactionByHash", [hash]);
  if (!tx) return { found: false, hash, message: "Transaction not found on Hadrian." };
  const receipt = await browserRpc<{ status?: string; gasUsed?: string; contractAddress?: string | null; logs?: RpcLog[] } | null>("eth_getTransactionReceipt", [hash]);
  const logs = (receipt?.logs ?? []).map((log) => ({ address: log.address, topics: log.topics, data: log.data, removed: log.removed, logIndex: hexNumber(log.logIndex), index: hexNumber(log.logIndex), decoded: decodeTransfer(log) }));
  return { found: true, hash: tx.hash, from: tx.from, to: tx.to, value: tx.value, valueWei: hexNumber(tx.value), blockNumber: hexNumber(tx.blockNumber), transactionIndex: hexNumber(tx.transactionIndex), gasLimit: hexNumber(tx.gas), gasPriceWei: hexNumber(tx.gasPrice), status: receipt?.status === "0x1" ? "success" : receipt?.status === "0x0" ? "failed" : "pending or unavailable", gasUsed: hexNumber(receipt?.gasUsed), contractAddress: receipt?.contractAddress ?? null, logCount: logs.length, logs };
}

function shortAddress(value?: string | null) {
  if (!value) return "Contract creation";
  if (value.length < 18) return value;
  return `${value.slice(0, 10)}...${value.slice(-8)}`;
}

function formatDate(timestamp?: number | null) {
  if (timestamp == null) return "Unavailable";
  return new Date(timestamp * 1000).toLocaleString();
}

function Card({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`rounded-2xl border border-white/10 bg-white/[0.03] p-5 sm:p-6 ${className}`}>
      {children}
    </div>
  );
}

function Label({ children }: { children: React.ReactNode }) {
  return <p className="text-xs text-gray-500">{children}</p>;
}

function Value({ children }: { children: React.ReactNode }) {
  return <p className="mt-2 break-all text-sm leading-6 text-gray-200">{children}</p>;
}

export default function Home() {
  const [network, setNetwork] = useState<NetworkData | null>(null);
  const [recent, setRecent] = useState<RecentBlockData | null>(null);
  const [blockInput, setBlockInput] = useState("");
  const [blockError, setBlockError] = useState("");
  const [hash, setHash] = useState("");
  const [transaction, setTransaction] = useState<TransactionData | null>(null);
  const [loading, setLoading] = useState(false);
  const [networkLoading, setNetworkLoading] = useState(true);
  const [recentLoading, setRecentLoading] = useState(true);
  const [error, setError] = useState("");

  async function checkNetwork() {
    setNetworkLoading(true);
    try {
      const response = await fetch("/api/hadrian", { cache: "no-store" });
      const data: NetworkData = await response.json();
      if (!response.ok || !data.connected) throw new Error(data.error || "Hadrian is unavailable through the server.");
      setNetwork(data);
    } catch {
      try {
        const chainId = hexNumber(await browserRpc<string>("eth_chainId", []));
        setNetwork({ connected: chainId === 200010, name: "Rome Hadrian", chainId: chainId ?? undefined });
      } catch {
        setNetwork({ connected: false, error: "Could not reach Hadrian." });
      }
    } finally {
      setNetworkLoading(false);
    }
  }

  async function loadRecentBlock(blockNumber?: string) {
    setRecentLoading(true);
    setBlockError("");

    try {
      const query =
        blockNumber === undefined
          ? ""
          : `?block=${encodeURIComponent(blockNumber)}`;

      const response = await fetch(`/api/hadrian/recent${query}`, {
        cache: "no-store",
      });
      const data: RecentBlockData = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Could not load this block.");
      }

      setRecent(data);
      setBlockInput(String(data.blockNumber ?? ""));
    } catch (err) {
      try {
        const data = await loadBlockDirect(blockNumber);
        setRecent(data);
        setBlockInput(String(data.blockNumber ?? ""));
      } catch (directError) {
        setBlockError(directError instanceof Error ? directError.message : err instanceof Error ? err.message : "Could not load block data.");
      }
    } finally {
      setRecentLoading(false);
    }
  }

  useEffect(() => {
    // These calls synchronize the dashboard with the external Hadrian network on mount.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void checkNetwork();
    void loadRecentBlock();
  }, []);

  async function searchBlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleanBlock = blockInput.trim();

    if (!/^\d+$/.test(cleanBlock)) {
      setBlockError("Enter a valid non-negative block number.");
      return;
    }

    if (!Number.isSafeInteger(Number(cleanBlock))) {
      setBlockError("That block number is too large.");
      return;
    }

    await loadRecentBlock(cleanBlock);
  }

  async function inspectTransaction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setTransaction(null);

    const cleanHash = hash.trim();

    if (!/^0x[a-fA-F0-9]{64}$/.test(cleanHash)) {
      setError("Enter a valid transaction hash beginning with 0x.");
      return;
    }

    setLoading(true);

    try {
      const response = await fetch(
        `/api/hadrian/transaction?hash=${encodeURIComponent(cleanHash)}`,
        { cache: "no-store" }
      );
      const data: TransactionData = await response.json();

      if (!response.ok) {
        throw new Error(data.error || data.message || "Could not inspect transaction.");
      }

      setTransaction(data);

      if (data.found === false) {
        setError(data.message || "Transaction not found on Hadrian.");
      }
    } catch {
      try {
        const data = await inspectTransactionDirect(cleanHash);
        setTransaction(data);
        if (!data.found) setError(data.message || "Transaction not found on Hadrian.");
      } catch (directError) {
        setError(directError instanceof Error ? directError.message : "Unable to contact Hadrian. Try again.");
      }
    } finally {
      setLoading(false);
    }
  }

  function chooseTransaction(txHash: string) {
    setHash(txHash);
    setError("");
    document.getElementById("explorer")?.scrollIntoView({
      behavior: "smooth",
    });
  }

  const details: [string, string][] = transaction
    ? [
        ["Transaction hash", transaction.hash ?? "Unavailable"],
        ["Block number", transaction.blockNumber?.toLocaleString() ?? "Pending"],
        ["From", transaction.from ?? "Unavailable"],
        ["To", transaction.to ?? "Contract creation"],
        ["Gas limit", transaction.gasLimit?.toLocaleString() ?? "Unavailable"],
        ["Gas used", transaction.gasUsed?.toLocaleString() ?? "Pending"],
        [
          "Gas price (wei per gas)",
          transaction.gasPriceWei?.toLocaleString() ?? "Unavailable",
        ],
        [
          "Transaction index",
          transaction.transactionIndex?.toString() ?? "Pending",
        ],
        [
          "Value (wei)",
          transaction.valueWei?.toLocaleString() ?? "Unavailable",
        ],
        ["Created contract", transaction.contractAddress ?? "None"],
      ]
    : [];

  return (
    <main className="min-h-screen bg-[#080811] px-4 py-8 text-white sm:px-8">
      <div className="mx-auto max-w-6xl">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-6">
          <Link href="/" className="text-2xl font-bold tracking-tight">
            <span className="text-violet-400">Rome</span>Flow
          </Link>

          <div className="flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-4 py-2 text-sm">
            <span
              className={`h-2.5 w-2.5 rounded-full ${
                networkLoading
                  ? "bg-yellow-400"
                  : network?.connected
                    ? "bg-green-400"
                    : "bg-red-400"
              }`}
            />
            {networkLoading
              ? "Checking network..."
              : network?.connected
                ? "Hadrian connected"
                : "Network disconnected"}
          </div>
        </header>

        <WalletGrader />

        <section className="border-t border-white/10 py-14 sm:py-20">
          <p className="mb-4 text-sm font-semibold uppercase tracking-[0.25em] text-violet-300">
            Rome Protocol · Hadrian Testnet
          </p>
          <h1 className="max-w-3xl text-4xl font-bold leading-tight sm:text-6xl">
            Your window into <span className="text-violet-400">Rome onchain.</span>
          </h1>
          <p className="mt-6 max-w-2xl text-base leading-7 text-gray-400 sm:text-lg">
            Explore Hadrian blocks, inspect transactions, and decode recognized
            contract events into readable details.
          </p>

          <div className="mt-8 flex flex-wrap gap-3">
            <a href="#latest-block" className="rounded-xl bg-violet-600 px-5 py-3 font-semibold hover:bg-violet-500">
              Explore blocks
            </a>
            <a href="#explorer" className="rounded-xl border border-white/15 px-5 py-3 font-semibold hover:bg-white/5">
              Inspect a transaction
            </a>
            <a href={explorerUrl} target="_blank" rel="noreferrer" className="rounded-xl border border-white/15 px-5 py-3 font-semibold hover:bg-white/5">
              Open block explorer ↗
            </a>
          </div>
        </section>

        <section className="grid gap-4 sm:grid-cols-3">
          <Card>
            <Label>Network</Label>
            <h2 className="mt-3 text-xl font-semibold">Rome Hadrian</h2>
            <p className="mt-2 text-sm text-gray-500">Testnet environment</p>
          </Card>
          <Card>
            <Label>Chain ID</Label>
            <h2 className="mt-3 text-xl font-semibold">{network?.chainId ?? "200010"}</h2>
            <p className="mt-2 text-sm text-gray-500">EVM-compatible network</p>
          </Card>
          <Card>
            <Label>Connection status</Label>
            <h2 className="mt-3 text-xl font-semibold">
              {networkLoading ? "Checking..." : network?.connected ? "Operational" : "Unavailable"}
            </h2>
            <button onClick={() => void checkNetwork()} type="button" className="mt-3 text-sm text-violet-300 hover:text-violet-200">
              Check again ↻
            </button>
            {network?.error && <p className="mt-2 break-words text-xs text-red-300">{network.error}</p>}
          </Card>
        </section>

        <section id="latest-block" className="py-14">
          <div className="mb-7">
            <p className="text-sm font-semibold uppercase tracking-widest text-violet-300">Onchain data</p>
            <h2 className="mt-3 text-3xl font-bold">Block explorer</h2>
            <p className="mt-3 max-w-2xl leading-7 text-gray-400">
              Search any block number and inspect the transactions returned by Hadrian.
            </p>
          </div>

          <Card>
            <form onSubmit={searchBlock}>
              <label htmlFor="blockNumber" className="mb-3 block text-sm font-medium text-gray-300">
                Block number
              </label>
              <div className="flex flex-col gap-3 sm:flex-row">
                <input
                  id="blockNumber"
                  type="number"
                  min="0"
                  step="1"
                  value={blockInput}
                  onChange={(event) => setBlockInput(event.target.value)}
                  placeholder="Enter a block number"
                  className="min-w-0 flex-1 rounded-xl border border-white/10 bg-black/30 px-4 py-3 text-sm outline-none focus:border-violet-500"
                />
                <button type="submit" disabled={recentLoading} className="rounded-xl bg-violet-600 px-6 py-3 font-semibold hover:bg-violet-500 disabled:opacity-60">
                  {recentLoading ? "Loading..." : "Search block"}
                </button>
                <button type="button" disabled={recentLoading} onClick={() => void loadRecentBlock()} className="rounded-xl border border-white/15 px-5 py-3 font-semibold hover:bg-white/5 disabled:opacity-60">
                  Latest block
                </button>
              </div>
              {blockError && <p role="alert" className="mt-4 break-words rounded-xl border border-red-500/20 bg-red-500/10 p-4 text-sm text-red-300">{blockError}</p>}
            </form>
          </Card>

          {recentLoading && !recent && (
            <Card className="mt-5"><p className="text-gray-400">Loading block data from Hadrian...</p></Card>
          )}

          {recent && (
            <>
              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                <Card>
                  <Label>Selected block</Label>
                  <h3 className="mt-3 break-words text-3xl font-bold text-violet-300">#{recent.blockNumber?.toLocaleString() ?? "Unavailable"}</h3>
                  <p className="mt-2 text-sm text-gray-500">Block returned by the Hadrian RPC</p>
                </Card>
                <Card>
                  <Label>Transactions in block</Label>
                  <h3 className="mt-3 text-3xl font-bold">{recent.transactionCount ?? 0}</h3>
                  <p className="mt-2 text-sm text-gray-500">Transactions included in this block</p>
                </Card>
              </div>

              <Card className="mt-4">
                <Label>Block timestamp</Label>
                <Value>{formatDate(recent.timestamp)}</Value>
                <div className="mt-5">
                  <Label>Block hash</Label>
                  <Value>{recent.blockHash ?? "Unavailable"}</Value>
                </div>
                <div className="mt-5">
                  <Label>Parent block hash</Label>
                  <Value>{recent.parentHash ?? "Unavailable"}</Value>
                </div>
              </Card>

              <Card className="mt-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h3 className="text-xl font-semibold">Block transactions</h3>
                  <span className="rounded-full border border-white/10 px-3 py-1 text-sm text-gray-300">
                    {recent.transactions?.length ?? 0} listed
                  </span>
                </div>

                {!recent.transactions?.length ? (
                  <p className="mt-5 rounded-xl border border-white/10 bg-black/20 p-5 text-sm leading-6 text-gray-400">
                    No transactions were returned for this block. Try another block or load the latest block.
                  </p>
                ) : (
                  <div className="mt-5 space-y-3">
                    {recent.transactions.map((tx, index) => (
                      <article key={tx.hash} className="rounded-xl border border-white/10 bg-black/20 p-4">
                        <p className="text-xs text-gray-500">
                          Transaction {index + 1}
                          {tx.transactionIndex != null ? ` · Index ${tx.transactionIndex}` : ""}
                        </p>
                        <p className="mt-2 break-all font-mono text-xs leading-5 text-violet-200">{tx.hash}</p>
                        <div className="mt-4 grid gap-3 sm:grid-cols-2">
                          <div><Label>From</Label><Value>{shortAddress(tx.from)}</Value></div>
                          <div><Label>To</Label><Value>{shortAddress(tx.to)}</Value></div>
                          <div><Label>Value (wei)</Label><Value>{tx.valueWei?.toLocaleString() ?? "Unavailable"}</Value></div>
                          <div><Label>Gas limit</Label><Value>{tx.gasLimit?.toLocaleString() ?? "Unavailable"}</Value></div>
                        </div>
                        <button type="button" onClick={() => chooseTransaction(tx.hash)} className="mt-4 rounded-lg bg-violet-600/20 px-4 py-2 text-sm font-semibold text-violet-200 hover:bg-violet-600/30">
                          Inspect this transaction ↓
                        </button>
                      </article>
                    ))}
                  </div>
                )}
              </Card>
            </>
          )}
        </section>

        <section id="explorer" className="py-14 sm:py-20">
          <div className="mb-7">
            <p className="text-sm font-semibold uppercase tracking-widest text-violet-300">Transaction tools</p>
            <h2 className="mt-3 text-3xl font-bold">Transaction inspector</h2>
            <p className="mt-3 max-w-2xl leading-7 text-gray-400">
              Inspect sender, recipient, block details, gas, status, and recognized event logs.
            </p>
          </div>

          <Card>
            <form onSubmit={inspectTransaction}>
              <label htmlFor="transactionHash" className="mb-3 block text-sm font-medium text-gray-300">
                Transaction hash
              </label>
              <div className="flex flex-col gap-3 sm:flex-row">
                <input
                  id="transactionHash"
                  type="text"
                  value={hash}
                  onChange={(event) => setHash(event.target.value)}
                  placeholder="0x..."
                  spellCheck={false}
                  autoComplete="off"
                  className="min-w-0 flex-1 rounded-xl border border-white/10 bg-black/30 px-4 py-3 text-sm outline-none focus:border-violet-500"
                />
                <button type="submit" disabled={loading} className="rounded-xl bg-violet-600 px-6 py-3 font-semibold hover:bg-violet-500 disabled:opacity-60">
                  {loading ? "Inspecting..." : "Inspect transaction"}
                </button>
              </div>
              {error && <p role="alert" className="mt-4 break-words rounded-xl border border-red-500/20 bg-red-500/10 p-4 text-sm text-red-300">{error}</p>}
            </form>
          </Card>

          {transaction?.found === true && (
            <Card className="mt-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-xl font-semibold">Transaction details</h3>
                <span className={`rounded-full px-3 py-1 text-xs font-semibold ${
                  transaction.status === "success"
                    ? "bg-green-500/10 text-green-300"
                    : transaction.status === "failed"
                      ? "bg-red-500/10 text-red-300"
                      : "bg-yellow-500/10 text-yellow-300"
                }`}>
                  {transaction.status ?? "Unknown"}
                </span>
              </div>

              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                {details.map(([label, value]) => (
                  <div key={label} className="min-w-0 rounded-xl border border-white/10 bg-black/20 p-4">
                    <Label>{label}</Label>
                    <Value>
                      {label === "From" || label === "To" ? shortAddress(value) : value}
                    </Value>
                    {(label === "From" || label === "To") && (
                      <p className="mt-1 break-all text-xs text-gray-500">{value}</p>
                    )}
                  </div>
                ))}
              </div>

              <div className="mt-8 border-t border-white/10 pt-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-xl font-semibold">Event logs</h3>
                    <p className="mt-1 text-sm text-gray-400">Recognized events are shown in readable form where possible.</p>
                  </div>
                  <span className="rounded-full border border-violet-400/20 bg-violet-400/10 px-3 py-1 text-sm text-violet-200">
                    {transaction.logCount ?? transaction.logs?.length ?? 0} logs
                  </span>
                </div>

                {!transaction.logs?.length ? (
                  <div className="mt-4 rounded-xl border border-white/10 bg-black/20 p-5 text-sm leading-6 text-gray-400">
                    No event logs were returned for this transaction.
                  </div>
                ) : (
                  <div className="mt-4 space-y-4">
                    {transaction.logs.map((log, index) => (
                      <article key={`${log.logIndex ?? index}-${index}`} className="rounded-xl border border-white/10 bg-black/20 p-4 sm:p-5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h4 className="font-semibold">Event log #{log.logIndex ?? log.index ?? index}</h4>
                          <span className="text-xs text-gray-500">{log.removed ? "Removed" : "Included in receipt"}</span>
                        </div>

                        <div className="mt-4">
                          <Label>Emitting contract</Label>
                          <Value>{log.address ?? "Unavailable"}</Value>
                        </div>

                        {log.decoded && (
                          <div className="mt-4 rounded-xl border border-green-400/20 bg-green-400/5 p-4">
                            <p className="text-xs font-semibold uppercase tracking-wider text-green-300">Decoded event</p>
                            <h5 className="mt-2 text-lg font-semibold text-white">{log.decoded.name}</h5>
                            <div className="mt-4 grid gap-3 sm:grid-cols-2">
                              <div><Label>Sender</Label><Value>{log.decoded.from}</Value></div>
                              <div><Label>Receiver</Label><Value>{log.decoded.to}</Value></div>
                            </div>
                            <div className="mt-4">
                              <Label>Raw token amount</Label>
                              <Value>{log.decoded.valueRaw}</Value>
                            </div>
                            <p className="mt-3 text-xs leading-5 text-gray-400">{log.decoded.note}</p>
                          </div>
                        )}

                        {!log.decoded && (
                          <p className="mt-3 text-xs text-gray-500">
                            No supported decoder matched this log. Raw event data is available below.
                          </p>
                        )}

                        <div className="mt-4">
                          <Label>Topics ({log.topics.length})</Label>
                          {log.topics.length === 0 ? (
                            <p className="mt-2 text-sm text-gray-400">No topics returned.</p>
                          ) : (
                            <div className="mt-2 space-y-2">
                              {log.topics.map((topic, topicIndex) => (
                                <div key={`${topicIndex}-${topic}`} className="rounded-lg border border-white/5 bg-white/[0.03] p-3">
                                  <p className="mb-1 text-xs text-gray-500">
                                    Topic {topicIndex}{topicIndex === 0 ? " · Event signature hash" : ""}
                                  </p>
                                  <p className="break-all font-mono text-xs leading-5 text-violet-200">{topic}</p>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>

                        <div className="mt-4">
                          <Label>Raw data</Label>
                          <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all rounded-lg border border-white/5 bg-white/[0.03] p-3 font-mono text-xs leading-5 text-gray-300">{log.data || "0x"}</pre>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </div>

              {transaction.hash && (
                <a
                  href={`${explorerUrl}tx/${transaction.hash}`}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-6 inline-flex text-sm font-medium text-violet-300 hover:text-violet-200"
                >
                  View transaction in explorer ↗
                </a>
              )}
            </Card>
          )}

          {transaction?.found === false && (
            <Card className="mt-5">
              <p className="text-yellow-200">{transaction.message || "Transaction not found on Hadrian."}</p>
            </Card>
          )}
        </section>

        <footer className="border-t border-white/10 py-6 text-sm text-gray-500">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p>RomeFlow · Built for Rome Hadrian Testnet</p>
            <a href="https://romeprotocol.xyz/" target="_blank" rel="noreferrer" className="hover:text-violet-300">
              Rome Protocol ↗
            </a>
          </div>
        </footer>
      </div>
    </main>
  );
}
