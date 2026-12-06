import { NextResponse } from "next/server";
import { prewarmAgyAcpDaemon } from "@/lib/cli-provider-compat";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

let acpPrewarmTriggered = false;

export async function GET() {
  if (!acpPrewarmTriggered) {
    acpPrewarmTriggered = true;
    try {
      prewarmAgyAcpDaemon();
    } catch {
      // Non-critical warmup
    }
  }
  return NextResponse.json(
    { ok: true, service: "bitter-ai" },
    { headers: { "Cache-Control": "no-store" } }
  );
}
