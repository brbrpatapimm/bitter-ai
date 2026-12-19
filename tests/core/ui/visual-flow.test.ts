import { test } from "vitest";
import assert from "node:assert/strict";

test("visual-flow-parser: parses 5-layer MCP ASCII, Mermaid, Arrow pipelines, JSON flow & ignores source code", async () => {
  const vf = (await import(
    "@/lib/visual-flow-parser"
  )) as typeof import("@/lib/visual-flow-parser");

  const ascii = `AI / MCP Client (Bitter AI / IDE / Agent)
   │  Streamable HTTP: http://127.0.0.1:25580/mcp (JSON-RPC 2.0 + Bearer Token)
   │  [+ Opsional Node/Python stdio-to-HTTP shim untuk MCP client berbasis stdio]
   ▼
[Minecraft Client Mod — JVM Process]
├── Layer 1: MCP Core & Safety
│   ├── Embedded HTTP MCP Server (127.0.0.1 only, token auth)
│   ├── Render-Thread Dispatcher (MinecraftClient.execute + timeout guard)
│   └── Emergency Kill-Switch (/mcp stopall + keybind + script watchdog)
│
├── Layer 2: World, GUI & Performance Scanners
│   ├── World Scanner (Entity + NBT/DataTracker, Block + BlockEntity, Chunk, Light, Raycast)
│   ├── Screen & GUI Inspector (Active Screen, Slot/DataComponents, Widget tree + bounds)
│   └── Performance Profiler (FPS, frame-time, entity/chunk heatmap, JVM heap/GC)
│
├── Layer 3: Deep "Debug Anything" Engine
│   ├── Packet Sniffer Mixin (ClientConnection S2C/C2S capture, filter, counter, field dump)
│   ├── Live Event & Log Ring Buffer (Log4j appender, chat, sound, particle, block/entity delta, errors)
│   ├── Universal JVM/Reflection Inspector (navigasi object graph dari client/world/player/mod lain)
│   └── 3D/2D Visual Debug Renderer (box, line, path, tracer, floating label sementara)
│
├── Layer 4: Client Action & Input Simulator
│   ├── Virtual Movement & Look (override KeyBinding/Input per-tick + yaw/pitch smooth/instant)
│   ├── World Interaction (interactBlock, attackBlock, attackEntity, interactEntity, hotbar/useItem)
│   └── GUI Automation (clickSlot, clickWidget by text/index, typeText, pressKey, closeScreen)
│
└── Layer 5: Dynamic Client Script Runner
    ├── JavaScript Engine (one-shot eval & persistent event/tick scripts)
    ├── Stable Facade API (mc.world, mc.player, mc.scan, mc.input, mc.gui, mc.packets, mc.render, mc.reflect)
    └── Lifecycle Manager (start, stop, list, reload, tick-budget limiter)`;

  const graph = vf.parseVisualFlowBlock(ascii, "");
  assert.ok(graph, "5-layer MCP ASCII blueprint should parse");
  assert.equal(graph.sourceKind, "ascii-architecture");
  assert.equal(graph.nodes.length, 7);
  assert.equal(graph.edges.length, 6);
  assert.equal(graph.nodes[0].role, "entry");
  assert.equal(graph.nodes[1].role, "hub");
  assert.equal(graph.nodes[2].badge, "L1");
  assert.equal(graph.nodes[2].details.length, 3);
  assert.equal(graph.nodes[4].details.length, 4);

  const layout = vf.computeVisualFlowLayout(graph);
  assert.equal(layout.nodes.length, 7);
  assert.equal(layout.edges.length, 6);
  assert.ok(layout.width > 400 && layout.height > 150);

  const mermaid = `flowchart LR
  U[User Prompt] -->|POST /api/chat| R(Intent Router)
  R --> T[Tool Runner]
  R --> M[Memory Recall]
  T --> V[Verification]
  M --> V
  V --> O[Final Answer]`;
  const mGraph = vf.parseVisualFlowBlock(mermaid, "mermaid");
  assert.ok(mGraph, "Mermaid flowchart should parse");
  assert.equal(mGraph.sourceKind, "mermaid");
  assert.equal(mGraph.nodes.length, 6);
  assert.equal(mGraph.edges.length, 6);
  assert.equal(mGraph.edges[0].label, "POST /api/chat");

  const pipe = "Client -> API Gateway -> Auth Middleware -> Worker -> Postgres";
  const pGraph = vf.parseVisualFlowBlock(pipe, "text");
  assert.ok(pGraph, "Arrow pipeline should parse");
  assert.equal(pGraph.sourceKind, "arrow-pipeline");
  assert.equal(pGraph.nodes.length, 5);
  assert.equal(pGraph.edges.length, 4);

  const jsonSpec = JSON.stringify({
    title: "Payment Pipeline",
    nodes: [
      { id: "a", label: "Checkout UI", role: "entry" },
      { id: "b", label: "Stripe Intent", role: "process", details: ["Idempotency key"] },
      { id: "c", label: "Settlement", role: "terminal" },
    ],
    edges: [
      { from: "a", to: "b", label: "HTTPS" },
      { from: "b", to: "c", label: "Webhook" },
    ],
  });
  const jGraph = vf.parseVisualFlowBlock(jsonSpec, "flow");
  assert.ok(jGraph, "Structured JSON flow should parse");
  assert.equal(jGraph.title, "Payment Pipeline");
  assert.equal(jGraph.nodes.length, 3);

  // Negative guards: source code & plain file trees must remain normal code blocks
  assert.equal(
    vf.parseVisualFlowBlock('import React from "react";\nexport function Demo() { return <div />; }', "tsx"),
    null
  );
  assert.equal(
    vf.parseVisualFlowBlock("src/\n├── index.ts\n├── app.tsx\n├── utils.ts\n└── styles.css", ""),
    null
  );
});
