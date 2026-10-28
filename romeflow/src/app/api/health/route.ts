import { checkHadrianHealth } from "@/lib/wallet-index";
import { connection } from "next/server";

export async function GET() {
  await connection();
  try {
    const health = await checkHadrianHealth();
    if (!health.ok || !health.storageConfigured) { console.error("romeflow_health_degraded", health); return Response.json({ ...health, status: "degraded" }, { status: 503 }); }
    return Response.json({ ...health, status: "healthy", checkedAt: new Date().toISOString() });
  } catch (error) {
    console.error("romeflow_health_failed", { message: error instanceof Error ? error.message : "unknown" });
    return Response.json({ ok: false, status: "unhealthy", error: error instanceof Error ? error.message : "Health check failed" }, { status: 503 });
  }
}
