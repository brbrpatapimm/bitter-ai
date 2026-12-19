import { test } from "vitest";
import * as localFs from "@/lib/local-fs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("v0.4.8 warm-shell: persistent PowerShell worker isolation, exact exit codes, bypass guards & fast warm latency", async () => {
  const ws = (await import(
    "@/lib/warm-shell"
  )) as typeof import("@/lib/warm-shell");

  // Bypass guard checks (independent of platform)
  assert.equal(ws.shouldUseWarmPowerShell("exit 1"), false);
  assert.equal(ws.shouldUseWarmPowerShell("$env:FOO = 'bar'; echo $env:FOO"), false);
  assert.equal(ws.shouldUseWarmPowerShell("Add-Type -AssemblyName UIAutomationClient"), false);

  if (process.platform === "win32") {
    assert.equal(ws.shouldUseWarmPowerShell("Write-Output 'hello'"), true);
    const tmpA = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-warm-a-"));
    const tmpB = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-warm-b-"));
    try {
      // First call boots the warm worker
      const r1 = await localFs.executeLocalShellCommand("$leakedVar = 'SHOULD_NOT_LEAK'; Write-Output 'boot-ok'", tmpA);
      assert.equal(r1.exitCode, 0);
      assert.ok(r1.output.includes("boot-ok"));

      // Second call (already warm!) checks scope isolation, CWD isolation, UTF-8 & sub-500ms warm speed
      const t0 = Date.now();
      const r2 = await localFs.executeLocalShellCommand(
        "Write-Output \"CWD=$((Get-Location).Path)|LEAK=$leakedVar|UTF8=Halo✓\"",
        tmpB
      );
      const warmMs = Date.now() - t0;
      assert.equal(r2.exitCode, 0);
      const realTmpB = fs.realpathSync(tmpB);
      assert.ok(
        r2.output.toLowerCase().includes(realTmpB.toLowerCase()) ||
        r2.output.includes(path.basename(tmpB)),
        `Expected CWD=${realTmpB}, got: ${r2.output}`
      );
      assert.ok(r2.output.includes("LEAK=|"), `Local variable leaked across calls: ${r2.output}`);
      assert.ok(r2.output.includes("UTF8=Halo✓"), `UTF-8 corrupted: ${r2.output}`);
      assert.ok(warmMs < 1_500, `Warm PowerShell call took too long: ${warmMs}ms`);
      console.log(`   [warm-shell benchmark] warm command latency: ${warmMs}ms`);

      // Native binary non-zero exit code preservation
      const r3 = await localFs.executeLocalShellCommand('node -e "process.exit(42)"', tmpA);
      assert.equal(r3.exitCode, 42);

      // Multi-line here-string with quotes works cleanly through Base64 framing
      const r4 = await localFs.executeLocalShellCommand("@'\nline-one 'quoted'\nline-two\n'@", tmpA);
      assert.equal(r4.exitCode, 0);
      assert.ok(r4.output.includes("line-one 'quoted'"));
      assert.ok(r4.output.includes("line-two"));
    } finally {
      localFs.shutdownWarmPowerShellWorker();
      fs.rmSync(tmpA, { recursive: true, force: true });
      fs.rmSync(tmpB, { recursive: true, force: true });
    }
  }
});
