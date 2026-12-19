import { test } from "vitest";
import * as localFs from "@/lib/local-fs";
import assert from "node:assert/strict";

test("stress-hardening: adaptive shell timeouts, sanitized child env, port 3000 dev-server guard & image-audit subagent block", async () => {
  const devServer = await import("@/lib/dev-server");
  const subagentsMod = await import("@/lib/subagents");

  // Adaptive command timeouts
  assert.equal(localFs.resolveAdaptiveCommandTimeoutMs("git status"), 45_000);
  assert.equal(localFs.resolveAdaptiveCommandTimeoutMs("npm install @tabler/icons-react"), 180_000);
  assert.equal(localFs.resolveAdaptiveCommandTimeoutMs("npx --yes create-next-app@latest my-app"), 180_000);
  assert.equal(localFs.resolveAdaptiveCommandTimeoutMs("npm run build"), 180_000);
  assert.equal(localFs.resolveAdaptiveCommandTimeoutMs("pip install matplotlib"), 180_000);
  assert.equal(localFs.resolveAdaptiveCommandTimeoutMs("echo hi", 90_000), 90_000);
  assert.equal(localFs.resolveAdaptiveCommandTimeoutMs("echo hi", 999_999), 300_000);

  // Sanitized child env strips leaked Bitter AI server NODE_ENV/PORT
  const prevNodeEnv = process.env.NODE_ENV;
  const prevPort = process.env.PORT;
  (process.env as Record<string, string | undefined>).NODE_ENV = "production";
  process.env.PORT = "3000";
  try {
    const cleanEnv = localFs.buildSanitizedChildEnv();
    assert.equal(cleanEnv.NODE_ENV, undefined, "NODE_ENV=production must be stripped from child shell env");
    assert.equal(cleanEnv.PORT, undefined, "PORT=3000 must be stripped from child shell env");
    assert.equal(cleanEnv.CI, "1");
    assert.equal(cleanEnv.npm_config_yes, "true");
    assert.equal(cleanEnv.PYTHONUTF8, "1");
    const withCustomPort = localFs.buildSanitizedChildEnv({ PORT: "3456" });
    assert.equal(withCustomPort.PORT, "3456");
  } finally {
    if (prevNodeEnv === undefined) delete (process.env as Record<string, string | undefined>).NODE_ENV;
    else (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
    if (prevPort === undefined) delete process.env.PORT;
    else process.env.PORT = prevPort;
  }

  // Dev server port 3000 collision guard
  const port3000Res = await devServer.startDevServer({
    command: "node server.js",
    cwd: process.cwd(),
    port: 3000,
  });
  assert.equal(port3000Res.ok, false, "Dev server must refuse reserved Bitter AI port 3000");
  assert.ok(/3000/i.test(port3000Res.error || ""));

  // Auto-subagent must NOT spawn codebase scouts on screenshot/image audits or non-code folders
  assert.equal(
    subagentsMod.planAutoSubagents({
      message: "Audit visual screenshot UI ini: temukan minimal 5 masalah kontras/hierarki/spacing",
      enabled: true,
      canUseLocalFs: true,
      hasWorkspaceFiles: true,
      hasImageAttachment: true,
      hasSourceCodeFiles: false,
      isDesktopControlTurn: false,
      autoDeepResearch: false,
    }),
    null,
    "Image/screenshot visual audit must NOT spawn codebase scouts"
  );
  assert.equal(
    subagentsMod.planAutoSubagents({
      message: "Audit dokumen presentasi dan perbaiki struktur slide ini",
      enabled: true,
      canUseLocalFs: true,
      hasWorkspaceFiles: true,
      hasImageAttachment: false,
      hasSourceCodeFiles: false,
      isDesktopControlTurn: false,
      autoDeepResearch: false,
    }),
    null,
    "Folder without source code files must NOT spawn codebase scouts"
  );
  const realAuditPlan = subagentsMod.planAutoSubagents({
    message: "Audit performa aplikasi Next.js ini dan temukan bottleneck memory leak",
    enabled: true,
    canUseLocalFs: true,
    hasWorkspaceFiles: true,
    hasImageAttachment: false,
    hasSourceCodeFiles: true,
    isDesktopControlTurn: false,
    autoDeepResearch: false,
  });
  assert.ok(realAuditPlan && realAuditPlan.tasks.length === 2, "Real codebase performance audit should still auto-spawn 2 scouts");
});
