import { test } from "vitest";
import * as localFs from "@/lib/local-fs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { root } from "@/tests/core/helpers/source";

test("64. v0.11.6 Full-Codebase Audit Hardening (Waves 1–3: SSRF Hex IPv6, Cloud VM RCE Block, Dedup Case Fix, Lenient Tool Args, Local /v1 & Runtime Guards)", async () => {
  const webMod = (await import(
    "@/lib/web-tools"
  )) as typeof import("@/lib/web-tools");
  const secMod = (await import(
    "@/lib/request-security"
  )) as typeof import("@/lib/request-security");
  const policyMod = (await import(
    "@/lib/command-policy"
  )) as typeof import("@/lib/command-policy");
  const wsCmdMod = (await import(
    "@/lib/workspace-command"
  )) as typeof import("@/lib/workspace-command");
  const effMod = (await import(
    "@/lib/efficiency-engine"
  )) as typeof import("@/lib/efficiency-engine");
  const guardMod = (await import(
    "@/lib/stream-guard"
  )) as typeof import("@/lib/stream-guard");
  const llmMod = (await import(
    "@/lib/llm"
  )) as typeof import("@/lib/llm");
  const localLlmMod = (await import(
    "@/lib/local-llm-hub"
  )) as typeof import("@/lib/local-llm-hub");
  const codeIntelMod = (await import(
    "@/lib/code-intel"
  )) as typeof import("@/lib/code-intel");

  // 1. C5: WHATWG IPv4-mapped IPv6 hex normalization & fe80::/10 blocked in both web-tools & request-security
  assert.equal(webMod.isBlockedPrivateHost(new URL("http://[::ffff:127.0.0.1]:3000/").hostname), true);
  assert.equal(webMod.isBlockedPrivateHost(new URL("http://[::ffff:169.254.169.254]/latest/meta-data/").hostname), true);
  assert.equal(webMod.isBlockedPrivateHost(new URL("http://[::ffff:10.0.0.1]/").hostname), true);
  assert.equal(webMod.isBlockedPrivateHost(new URL("http://[::ffff:172.16.0.1]/").hostname), true);
  assert.equal(webMod.isBlockedPrivateHost("fe90::1"), true);
  assert.equal(webMod.isBlockedPrivateHost("example.com"), false);
  assert.equal(secMod.isPrivateOrLinkLocalHostname(new URL("http://[::ffff:127.0.0.1]/").hostname), true);
  assert.equal(secMod.validateOutboundHttpUrl("http://[::ffff:169.254.169.254]/latest").ok, false);

  // 2. C7: Cloud workspace terminal rejects node:vm RCE
  assert.equal(policyMod.evaluateCommandPolicy("node exploit.js").allowed, false);
  assert.equal(wsCmdMod.executeWorkspaceCommand("ws", "node exploit.js", []).exitCode, 126);

  // 3. H2: collectUncompactedToolCallIds matches mixed-case "[Micro-Compacted " stubs
  const uncompacted = effMod.collectUncompactedToolCallIds([
    {
      role: "tool",
      tool_call_id: "tc_compacted",
      content: "[Micro-Compacted read_file output — re-read src/index.ts if needed]",
    },
    {
      role: "tool",
      tool_call_id: "tc_live",
      content: "export function greet(name: string) { return `hello ${name}`; }",
    },
  ]);
  assert.equal(uncompacted.has("tc_compacted"), false);
  assert.equal(uncompacted.has("tc_live"), true);

  // 4. M1: normalizeToolCalls parses lenient JSON and maps Path/Content aliases
  const normCalls = guardMod.normalizeToolCalls([
    {
      id: "call_1",
      name: "write_file",
      arguments: '{"Path":"src/demo.ts","Content":"line1\nline2"}',
    },
    {
      id: "call_2",
      name: "read_file",
      arguments: '{"Path":"src/demo.ts"}',
    },
  ]);
  const parsedWrite = JSON.parse(normCalls[0].arguments) as { path: string; content: string };
  const parsedRead = JSON.parse(normCalls[1].arguments) as { path: string };
  assert.equal(parsedWrite.path, "src/demo.ts");
  assert.ok(parsedWrite.content.includes("line1") && parsedWrite.content.includes("line2"));
  assert.equal(parsedRead.path, "src/demo.ts");

  // 5. M3: Permanent 400/404/422 is not transient same-model retryable & bare abort is never retryable
  const err400 = Object.assign(new Error("Bad request"), { status: 400 });
  const info400 = llmMod.isRateLimitOrRetryableError(err400);
  assert.equal(info400.transientRetryable, false);
  const infoAbort = llmMod.isRateLimitOrRetryableError(new Error("Request aborted by user"));
  assert.equal(infoAbort.retryable, false);
  assert.equal(infoAbort.transientRetryable, false);

  // 6. H20: Custom local LLM URL normalizes missing /v1
  const customEp = localLlmMod.resolveLocalEngineEndpoint("local-custom::qwen2.5", "http://127.0.0.1:8000");
  assert.equal(customEp?.baseUrl, "http://127.0.0.1:8000/v1");

  // 7. H12: editLocalFileBatch rejects insert_after falling inside a replace range
  const tmpEditDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-batch-edit-"));
  try {
    const targetFile = path.join(tmpEditDir, "sample.ts");
    const content = ["line1", "line2", "line3", "line4", "line5"].join("\n");
    fs.writeFileSync(targetFile, content, "utf8");
    const anchoredLines = localFs
      .formatFileWithHashAnchors(content, 1, 5)
      .split("\n")
      .map((l: string) => l.split(":")[0].trim());
    const batchRes = codeIntelMod.editLocalFileBatch(
      targetFile,
      [
        { start_anchor: anchoredLines[0], end_anchor: anchoredLines[3], replacement: "replaced" },
        { insert_after: anchoredLines[1], replacement: "inserted" },
      ],
      tmpEditDir
    );
    assert.equal(batchRes.ok, false);
    assert.match(batchRes.error || "", /falls inside replace/i);
  } finally {
    fs.rmSync(tmpEditDir, { recursive: true, force: true });
  }

  // 8. Structural verification of Waves 1–3 runtime & UI state guards
  const warmSrc = fs.readFileSync(path.resolve(root, "lib/warm-shell.ts"), "utf8");
  const cpSrc =
    fs.readFileSync(path.resolve(root, "lib/checkpoints.ts"), "utf8") +
    "\n" +
    fs.readFileSync(path.resolve(root, "lib/checkpoints/fs-store.ts"), "utf8") +
    "\n" +
    fs.readFileSync(path.resolve(root, "lib/checkpoints/storage.ts"), "utf8") +
    "\n" +
    fs.readFileSync(path.resolve(root, "lib/checkpoints/rollback.ts"), "utf8");
  const workspaceSrc = fs.readFileSync(path.resolve(root, "src-tauri/src/workspace.rs"), "utf8");
  const processSrc = fs.readFileSync(path.resolve(root, "src-tauri/src/process.rs"), "utf8");
  const autoSrc = fs.readFileSync(path.resolve(root, "lib/automations-store.ts"), "utf8");
  const shellSrc = fs.readFileSync(path.resolve(root, "components/app/shell/finish-chat-stream.ts"), "utf8");
  const chatSrc = fs.readFileSync(path.resolve(root, "components/app/chat-pane.tsx"), "utf8");
  const flowSrc =
    fs.readFileSync(path.resolve(root, "components/app/visual-flow-canvas.tsx"), "utf8") +
    "\n" +
    fs.readFileSync(path.resolve(root, "components/app/visual-flow/studio-export.ts"), "utf8");
  assert.ok(warmSrc.includes("tailBuf") && warmSrc.includes("$Error.Clear()") && warmSrc.includes("$env:TEMP"));
  assert.ok(cpSrc.includes("withCheckpointLock") && cpSrc.includes("writeFileAtomic"));
  assert.ok(workspaceSrc.includes("is_char_boundary") && processSrc.includes("ErrorKind::AddrInUse"));
  assert.ok(autoSrc.includes("getClientForModel") && autoSrc.includes("item.lastRunAt || item.createdAt"));
  const streamSrc = fs.readFileSync(path.resolve(root, "components/app/shell/use-chat-stream.ts"), "utf8");
  assert.ok(shellSrc.includes("supersededByNewRun") && streamSrc.includes("lastPromptByConvRef"));
  assert.ok(chatSrc.includes('streamingConvId.startsWith("__draft__:")'));
  assert.ok(flowSrc.includes("data-flow-node-bg"));
});
