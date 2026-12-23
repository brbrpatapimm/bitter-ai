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
  const testRunId = process.env.BITTER_TEST_RUN_ID?.trim() || null;
  const testRevision = process.env.BITTER_TEST_REVISION?.trim() || null;
  const testNonce = process.env.BITTER_TEST_NONCE?.trim() || null;
  return NextResponse.json(
    {
      ok: true,
      service: "bitter-ai",
      ...(testRunId ? { runId: testRunId } : {}),
      ...(testRevision ? { revision: testRevision } : {}),
      ...(testNonce ? { nonce: testNonce } : {}),
      ...(checkpointRecovery ? { checkpointRecovery } : {}),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
