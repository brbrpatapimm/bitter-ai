import { test } from "vitest";
import * as bitterSdk from "@/packages/sdk/src/index";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { root } from "@/tests/core/helpers/source";

test("openhands-sdk-cli: EventStream, defineTool, Conversation Security/StuckDetector, SSE parser & CLI flags", async () => {
  const tempSdkDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-sdk-ws-"));
  try {
    // EventStream
    const stream = new bitterSdk.EventStream();
    const observedKinds: string[] = [];
    const unsubscribe = stream.subscribe((ev) => {
      observedKinds.push(ev.kind);
    });
    stream.emit({ kind: "message", source: "user", role: "user", content: "hi" });
    stream.emit({ kind: "state_change", source: "environment", state: "running" });
    unsubscribe();
    stream.emit({ kind: "error", source: "environment", message: "after-unsub" });
    assert.deepEqual(observedKinds, ["message", "state_change"]);
    assert.equal(stream.filter("error").length, 1);
    assert.equal(stream.toJsonLines().split("\n").length, 3);

    // Workspace tools + path traversal guard
    const wsTools = bitterSdk.createWorkspaceTools(tempSdkDir);
    const writeTool = wsTools.find((t) => t.name === "write_file")!;
    const readTool = wsTools.find((t) => t.name === "read_file")!;
    await writeTool.execute(
      { path: "hello.txt", content: "sdk-ok" },
      { cwd: tempSdkDir }
    );
    const readRes = (await readTool.execute({ path: "hello.txt" }, { cwd: tempSdkDir })) as {
      content: string;
    };
    assert.equal(readRes.content, "sdk-ok");
    await assert.rejects(async () => {
      await readTool.execute({ path: "../outside.txt" }, { cwd: tempSdkDir });
    });

    // Custom defineTool + normal Agent/Conversation flow
    let pingStep = 0;
    const pingTool = bitterSdk.defineTool<{ target: string }>({
      name: "ping_service",
      description: "Check service health",
      parameters: {
        type: "object",
        properties: { target: { type: "string" } },
        required: ["target"],
      },
      mutating: false,
      execute: (args) => ({ alive: true, target: args.target }),
    });

    const healthyAgent = new bitterSdk.Agent({
      name: "HealthAgent",
      systemPrompt: "Check health",
      model: "mock-model",
      tools: [pingTool as unknown as import("@/packages/sdk/src/tools").ToolDefinition],
      completionProvider: async () => {
        pingStep += 1;
        if (pingStep === 1) {
          return {
            content: null,
            toolCalls: [
              {
                id: "call_ping_1",
                type: "function",
                function: { name: "ping_service", arguments: '{"target":"api"}' },
              },
            ],
          };
        }
        return { content: "Service API is healthy." };
      },
    });

    const convOk = new bitterSdk.Conversation({ agent: healthyAgent, workspaceCwd: tempSdkDir });
    const resOk = await convOk.run("Ping api");
    assert.equal(resOk.status, "finished");
    assert.equal(resOk.toolCallsCount, 1);
    assert.equal(resOk.finalResponse, "Service API is healthy.");

    // read_only SecurityPolicy blocking write_file cleanly
    let roStep = 0;
    const roAgent = new bitterSdk.Agent({
      name: "ReadOnlyAgent",
      systemPrompt: "Read-only",
      model: "mock-model",
      tools: wsTools,
      securityPolicy: "read_only",
      completionProvider: async () => {
        roStep += 1;
        if (roStep === 1) {
          return {
            content: null,
            toolCalls: [
              {
                id: "call_ro_1",
                type: "function",
                function: {
                  name: "write_file",
                  arguments: '{"path":"blocked.txt","content":"no"}',
                },
              },
            ],
          };
        }
        return { content: "Write blocked as expected." };
      },
    });
    const convRo = new bitterSdk.Conversation({ agent: roAgent, workspaceCwd: tempSdkDir });
    const resRo = await convRo.run("Try writing");
    assert.equal(resRo.status, "finished");
    assert.equal(fs.existsSync(path.join(tempSdkDir, "blocked.txt")), false);
    const blockedObs = convRo.eventStream.filter("observation").find((o) => o.blocked === true);
    assert.ok(blockedObs);

    // StuckDetector threshold === 3
    const stuckAgent = new bitterSdk.Agent({
      name: "StuckAgent",
      systemPrompt: "Loop test",
      model: "mock-model",
      tools: [pingTool as unknown as import("@/packages/sdk/src/tools").ToolDefinition],
      stuckThreshold: 3,
      maxIterations: 10,
      completionProvider: async () => ({
        content: null,
        toolCalls: [
          {
            id: `call_stuck_${Math.random()}`,
            type: "function",
            function: { name: "ping_service", arguments: '{"target":"same"}' },
          },
        ],
      }),
    });
    const convStuck = new bitterSdk.Conversation({ agent: stuckAgent, workspaceCwd: tempSdkDir });
    const resStuck = await convStuck.run("Repeat");
    assert.equal(resStuck.status, "stuck");

    // parseSseFrame checks
    const metaEv = bitterSdk.parseSseFrame('event: meta\ndata: {"conversationId":"abc-123"}');
    assert.equal(metaEv?.event, "meta");
    assert.equal(metaEv?.data.conversationId, "abc-123");
    const deltaEv = bitterSdk.parseSseFrame('event: delta\ndata: {"text":"hello"}');
    assert.equal(deltaEv?.event, "delta");
    assert.equal(deltaEv?.data.text, "hello");
    const errEv = bitterSdk.parseSseFrame('event: error\ndata: {"message":"bad"}');
    assert.equal(errEv?.event, "error");
    assert.equal(errEv?.data.message, "bad");

    // CLI compiled bundle smoke checks
    const cliEntry = path.resolve(root, "packages/cli/dist/index.js");
    assert.ok(fs.existsSync(cliEntry), "Compiled CLI dist/index.js should exist");
    const rootHelp = execFileSync(process.execPath, [cliEntry, "--help"], { encoding: "utf8" });
    assert.ok(rootHelp.includes("checkpoints"));
    assert.ok(rootHelp.includes("rollback"));
    assert.ok(rootHelp.includes("doctor"));
    const runHelp = execFileSync(process.execPath, [cliEntry, "run", "--help"], {
      encoding: "utf8",
    });
    assert.ok(runHelp.includes("--format"));
    assert.ok(runHelp.includes("--mode"));
    assert.ok(runHelp.includes("--cwd"));
    assert.ok(runHelp.includes("--file"));
    assert.ok(runHelp.includes("--output"));
  } finally {
    fs.rmSync(tempSdkDir, { recursive: true, force: true });
  }
});
