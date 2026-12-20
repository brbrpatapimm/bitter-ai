import { NextResponse } from "next/server";
import { ensureStartupCheckpointRecovery } from "@/lib/checkpoints";
import { prewarmAgyAcpDaemon } from "@/lib/cli-provider-compat";
import { isLocalDesktopRuntime } from "@/lib/local-fs";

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
  const checkpointRecovery = isLocalDesktopRuntime()
    ? await ensureStartupCheckpointRecovery().catch(() => null)
    : null;
  return NextResponse.json(
    {
      ok: true,
      service: "bitter-ai",
      ...(checkpointRecovery ? { checkpointRecovery } : {}),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
