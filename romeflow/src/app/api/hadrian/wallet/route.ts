import { analyzeIndexedWallet } from "@/lib/wallet-index";
import { connection } from "next/server";

export const maxDuration = 300;

export async function GET(request: Request) {
  await connection();
  const address = new URL(request.url).searchParams.get("address")?.trim().toLowerCase();
  if (!address || !/^0x[a-f0-9]{40}$/.test(address)) {
    return Response.json({ error: "Enter a valid 20-byte EVM wallet address." }, { status: 400 });
  }
  try {
    const result = await analyzeIndexedWallet(address);
    return Response.json(result, { headers: { "Cache-Control": "private, no-store", "X-RomeFlow-Index": result.cache.status } });
  } catch (error) {
    console.error("wallet_analysis_failed", { address, message: error instanceof Error ? error.message : "unknown" });
    return Response.json({ error: error instanceof Error ? error.message : "Unable to analyze this wallet on Hadrian." }, { status: 502 });
  }
}
