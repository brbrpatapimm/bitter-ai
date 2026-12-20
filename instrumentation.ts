export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.BITTER_LOCAL_MODE !== "1") return;
    const { ensureStartupCheckpointRecovery } = await import("./lib/checkpoints/recovery");
    await ensureStartupCheckpointRecovery().catch(() => undefined);
    const { startIdleRuntimeSweeper } = await import("./lib/runtime-hygiene");
    startIdleRuntimeSweeper();
  }
}
