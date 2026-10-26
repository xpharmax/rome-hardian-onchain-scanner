import { getChain } from "@rome-protocol/registry";

const hadrian = getChain(200010);

if (!hadrian) {
  throw new Error("Hadrian is missing from the Rome registry.");
}

export const HADRIAN_RPC = hadrian.rpcUrl;
export const HADRIAN_EXPLORER = hadrian.explorerUrl;
export const HADRIAN_CHAIN_ID = hadrian.chainId;
export const HADRIAN_NAME = hadrian.name;

export async function checkHadrianNetwork() {
  const response = await fetch(HADRIAN_RPC, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      method: "eth_chainId",
      params: [],
      id: 1,
    }),
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error("Hadrian RPC returned HTTP " + response.status);
  }

  const data = await response.json();

  if (data.error) {
    throw new Error(data.error.message || "Hadrian RPC request failed");
  }

  if (Number(data.result) !== HADRIAN_CHAIN_ID) {
      throw new Error("Unexpected chain ID: " + data.result);
  }

  return {
    connected: true,
    name: HADRIAN_NAME,
    chainId: Number(data.result),
    rpcUrl: HADRIAN_RPC,
  };
}

