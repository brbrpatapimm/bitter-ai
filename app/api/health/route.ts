import { NextResponse } from "next/server";
import { ensureStartupCheckpointRecovery } from "@/lib/checkpoints";
import { prewarmAgyAcpDaemon } from "@/lib/cli-provider-compat";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { ensureStartupMigrationPreflight } from "@/lib/migration/startup-preflight";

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
  const startupMigration = isLocalDesktopRuntime()
    ? await ensureStartupMigrationPreflight().catch(() => null)
    : null;
  const checkpointRecovery =
    isLocalDesktopRuntime() && startupMigration?.canWrite !== false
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
      ...(startupMigration
        ? {
            startupMigration: {
              status: startupMigration.status,
              readOnly: startupMigration.readOnly,
              canWrite: startupMigration.canWrite,
              totalQuarantinedCount: startupMigration.totalQuarantinedCount,
              uiNotice: startupMigration.uiNotice,
              restoreInstructions: startupMigration.restoreInstructions,
            },
          }
        : {}),
      ...(checkpointRecovery ? { checkpointRecovery } : {}),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
