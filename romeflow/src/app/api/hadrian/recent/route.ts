
const RPC_URL = "https://hadrian.testnet.romeprotocol.xyz/";

type RpcTransaction = {
  hash: string;
  from: string;
  to: string | null;
  value: string;
  gas?: string;
  gasPrice?: string;
  transactionIndex?: string;
};

type RpcBlock = {
  number: string;
  hash: string;
  parentHash: string;
  timestamp: string;
  transactions: RpcTransaction[];
};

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
    signal: AbortSignal.timeout(15000),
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
  if (!value || !/^0x[0-9a-f]+$/i.test(value)) {
    return null;
  }

  const result = Number.parseInt(value, 16);

  return Number.isSafeInteger(result) ? result : null;
}

function hexToDecimalString(value?: string | null): string | null {
  if (!value || !/^0x[0-9a-f]+$/i.test(value)) {
    return null;
  }

  return BigInt(value).toString(10);
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const blockParam = searchParams.get("block");

    let blockTag = "latest";

    if (blockParam !== null && blockParam.trim() !== "") {
      const cleanBlock = blockParam.trim();

      if (!/^\d+$/.test(cleanBlock)) {
        return Response.json(
          { error: "Block must be a non-negative whole number." },
          { status: 400 }
        );
      }

      const blockNumber = Number(cleanBlock);

      if (!Number.isSafeInteger(blockNumber)) {
        return Response.json(
          { error: "Block number is too large." },
          { status: 400 }
        );
      }

      blockTag = `0x${blockNumber.toString(16)}`;
    }

    const block = (await rpcCall("eth_getBlockByNumber", [
      blockTag,
      true,
    ])) as RpcBlock | null;

    if (!block) {
      return Response.json(
        { error: "Block not found on Hadrian." },
        { status: 404 }
      );
    }

    const transactions = (block.transactions ?? []).map((tx) => ({
      hash: tx.hash,
      from: tx.from,
      to: tx.to,
      valueWei: hexToDecimalString(tx.value),
      gasLimit: hexToNumber(tx.gas),
      gasPriceWei: hexToDecimalString(tx.gasPrice),
      transactionIndex: hexToNumber(tx.transactionIndex),
    }));

    return Response.json({
      connected: true,
      blockNumber: hexToNumber(block.number),
      blockHash: block.hash,
      parentHash: block.parentHash,
      timestamp: hexToNumber(block.timestamp),
      transactionCount: transactions.length,
      transactions,
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Unable to load Hadrian block data";

    return Response.json(
      { error: message, connected: false },
      { status: 502 }
    );
  }
}
