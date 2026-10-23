
const HADRIAN_RPC = "https://hadrian.testnet.romeprotocol.xyz/";

export async function checkHadrianNetwork() {
  const response = await fetch(HADRIAN_RPC, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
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

  if (data.result !== "0x30d4a") {
    throw new Error("Unexpected chain ID: " + data.result);
  }

  return {
    connected: true,
    name: "Rome Hadrian",
    chainId: Number(data.result),
    rpcUrl: HADRIAN_RPC,
  };
}
