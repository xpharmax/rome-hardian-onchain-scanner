
const RPC_URL = "https://hadrian.testnet.romeprotocol.xyz/";

const TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

async function rpcCall(method: string, params: unknown[]) {
  const response = await fetch(RPC_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      method,
      params,
      id: 1,
    }),
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error(`Hadrian RPC returned HTTP ${response.status}`);
  }

  const data = await response.json();

  if (data.error) {
    throw new Error(data.error.message || "RPC request failed");
  }

  return data.result;
}

function hexToNumber(value?: string | null): number | null {
  if (!value || !/^0x[0-9a-f]+$/i.test(value)) return null;
  return Number.parseInt(value, 16);
}

function decodeLog(log: {
  address: string;
  topics: string[];
  data: string;
}) {
  const signature = log.topics?.[0]?.toLowerCase();

  if (
    signature !== TRANSFER_TOPIC ||
    log.topics.length !== 3 ||
    !/^0x[0-9a-f]+$/i.test(log.data)
  ) {
    return null;
  }

  const fromTopic = log.topics[1];
  const toTopic = log.topics[2];

  if (
    !/^0x[0-9a-f]{64}$/i.test(fromTopic) ||
    !/^0x[0-9a-f]{64}$/i.test(toTopic)
  ) {
    return null;
  }

  return {
    name: "Transfer event (possible ERC-20)",
    kind: "transfer",
    contractAddress: log.address,
    from: `0x${fromTopic.slice(-40)}`,
    to: `0x${toTopic.slice(-40)}`,
    valueRaw: BigInt(log.data).toString(),
    note:
      "Raw amount only. Token decimals and contract type have not been verified; ERC-721 can share this event signature.",
  };
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const hash = searchParams.get("hash")?.trim();

    if (!hash || !/^0x[0-9a-f]{64}$/i.test(hash)) {
      return Response.json(
        { error: "Enter a valid 32-byte transaction hash." },
        { status: 400 }
      );
    }

    const tx = await rpcCall("eth_getTransactionByHash", [hash]);

    if (!tx) {
      return Response.json({
        found: false,
        hash,
        message: "Transaction not found on Hadrian.",
      });
    }

    const transaction = tx as {
      hash: string;
      from: string;
      to: string | null;
      value: string;
      blockNumber: string | null;
      transactionIndex: string | null;
      gas: string;
      gasPrice?: string;
    };

    const receipt = await rpcCall("eth_getTransactionReceipt", [hash]);

    const logs: {
      address: string;
      topics: string[];
      data: string;
      logIndex?: string;
      removed?: boolean;
    }[] = (receipt as {
      logs?: {
        address: string;
        topics: string[];
        data: string;
        logIndex?: string;
        removed?: boolean;
      }[];
    } | null)?.logs ?? [];

    const receiptData = receipt as {
      status?: string;
      gasUsed?: string;
      contractAddress?: string | null;
    } | null;

    const decodedLogs = logs.map((log) => ({
      ...log,
      index: hexToNumber(log.logIndex),
      decoded: decodeLog(log),
    }));

    return Response.json({
      found: true,
      hash: transaction.hash,
      from: transaction.from,
      to: transaction.to,
      value: transaction.value,
      valueWei: hexToNumber(transaction.value),
      blockNumber: hexToNumber(transaction.blockNumber),
      transactionIndex: hexToNumber(transaction.transactionIndex),
      gasLimit: hexToNumber(transaction.gas),
      gasPriceWei: hexToNumber(transaction.gasPrice),
      status:
        receiptData?.status === "0x1"
          ? "success"
          : receiptData?.status === "0x0"
            ? "failed"
            : "pending or unavailable",
      gasUsed: hexToNumber(receiptData?.gasUsed),
      contractAddress: receiptData?.contractAddress ?? null,
      logCount: decodedLogs.length,
      logs: decodedLogs,
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Unable to inspect this transaction.";

    return Response.json({ error: message }, { status: 502 });
  }
}
