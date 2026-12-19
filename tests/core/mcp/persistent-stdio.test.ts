import { test } from "vitest";
import * as hermes from "@/lib/bitter-guards";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("mcp-persistent-stdio-and-instructions: preserves stateful stdio process across calls & captures server instructions", async () => {
  const mcpClient = (await import(
    "@/lib/mcp-client"
  )) as typeof import("@/lib/mcp-client");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-mcp-persist-"));
  const serverScript = path.join(tmpDir, "mock-mcp.cjs");
  fs.writeFileSync(
    serverScript,
    `const readline = require('readline');
let callCount = 0;
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'mock-stateful-mcp', version: '1.0.0' },
        instructions: 'Always use live-reload for persistent loops and remember-game for findings.'
      }
    }) + '\\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        tools: [{ name: 'bump', description: 'Increments in-memory process counter.', inputSchema: { type: 'object', properties: {} } }]
      }
    }) + '\\n');
  } else if (msg.method === 'tools/call') {
    callCount += 1;
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { content: [{ type: 'text', text: JSON.stringify({ pid: process.pid, callCount }) }] }
    }) + '\\n');
  }
});
`,
    "utf8"
  );

  const mockServer = {
    id: `mock_stateful_${Date.now()}`,
    name: "Mock Stateful MCP",
    transport: "stdio" as const,
    command: process.execPath,
    args: [serverScript],
    enabled: true,
    source: "bitter" as const,
  };

  try {
    const inspected = await mcpClient.inspectMcpServer(mockServer, true);
    assert.equal(inspected.ok, true, `inspectMcpServer failed: ${inspected.error}`);
    assert.equal(inspected.serverName, "mock-stateful-mcp");
    assert.equal(
      inspected.instructions,
      "Always use live-reload for persistent loops and remember-game for findings.",
      "inspectMcpServer must capture official initialize.result.instructions"
    );
    assert.equal(inspected.tools.length, 1);

    const first = await mcpClient.callMcpServerTool(mockServer, "bump", {});
    const second = await mcpClient.callMcpServerTool(mockServer, "bump", {});
    assert.equal(first.ok, true, `1st MCP call failed: ${first.error}`);
    assert.equal(second.ok, true, `2nd MCP call failed: ${second.error}`);
    const p1 = JSON.parse(first.output) as { pid: number; callCount: number };
    const p2 = JSON.parse(second.output) as { pid: number; callCount: number };
    assert.equal(p1.pid, p2.pid, "Consecutive stdio MCP tool calls must reuse the same persistent process PID");
    assert.equal(p1.callCount, 1);
    assert.equal(p2.callCount, 2, "Persistent stdio MCP session must preserve in-memory state across calls");
    assert.ok(mcpClient.getActiveStdioMcpSessionCount() >= 1);

    mcpClient.closeMcpStdioSession(mockServer.id);
    mcpClient.invalidateMcpToolsCache(mockServer.id);

    // Schema-driven MCP argument normalization (`path` -> `filePath`, `name_filter` -> `nameFilter`)
    const normExec = mcpClient.normalizeMcpToolArgs(
      { path: "C:\\scripts\\auto.luau", name_filter: "World" },
      { properties: { filePath: { type: "string" }, nameFilter: { type: "string" } } }
    );
    assert.equal(normExec.filePath, "C:\\scripts\\auto.luau", "normalizeMcpToolArgs must map path -> filePath");
    assert.equal(normExec.nameFilter, "World", "normalizeMcpToolArgs must map snake_case -> camelCase");
    assert.equal("path" in normExec, false);

    // Long live trial-and-error cycles (edit -> mcp__real__live_reload -> edit) must never hit artificial file_churn
    const iterBreaker = new hermes.ToolLoopBreaker();
    for (let cycle = 0;cycle < 16;cycle++) {
      const ed = iterBreaker.checkAndRecord(
        "edit_file",
        JSON.stringify({ path: "auto.luau", target: `a${cycle}`, replacement: `b${cycle}` }),
        "C:\\scripts\\auto.luau"
      );
      assert.equal(ed.allowed, true, `Iterative live-test edit cycle ${cycle} must stay allowed`);
      assert.equal(
        iterBreaker.checkAndRecord("mcp__real__live_reload", JSON.stringify({ filePath: "auto.luau", label: "pnb" })).allowed,
        true
      );
    }
  } finally {
    mcpClient.closeMcpStdioSession(mockServer.id);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
