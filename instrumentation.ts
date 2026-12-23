export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.BITTER_LOCAL_MODE !== "1") return;
    const { ensureStartupMigrationPreflight } = await import("./lib/migration/startup-preflight");
    const migration = await ensureStartupMigrationPreflight().catch(() => null);
    if (migration?.readOnly || migration?.canWrite === false) {
      return;
    }
    const { ensureStartupCheckpointRecovery } = await import("./lib/checkpoints/recovery");
    await ensureStartupCheckpointRecovery().catch(() => undefined);
    const { startIdleRuntimeSweeper } = await import("./lib/runtime-hygiene");
    startIdleRuntimeSweeper();
  }
}
