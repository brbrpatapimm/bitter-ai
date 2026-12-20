import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { root } from "@/tests/core/helpers/source";

test("v0.5.0 Open Graph Studio: 2-line wrap, staggered feedback lanes, LR/TB toggle & Dual-Pane Live Source", async () => {
  const vfp = (await import(
    "@/lib/visual-flow-parser"
  )) as typeof import("@/lib/visual-flow-parser");

  const wrapped = vfp.wrapNodeLabel("Smooth Aim + Human Delay + Break", 21);
  assert.equal(wrapped.length, 2, "Long node label should cleanly wrap into 2 lines");
  assert.ok(wrapped[0].length <= 21 && wrapped[1].length > 0);

  const farmFlow = [
    "flowchart LR",
    "  A[Idle / Standby] -->|Keybind Start| B[Scan Area & Tentukan Baris]",
    "  B --> C[Jalan Menyisir Baris]",
    "  C --> D{Crop Matang di Jangkauan?}",
    "  D -->|Ya| E[Smooth Aim + Human Delay + Break]",
    "  E --> C",
    "  D -->|Ujung Baris| F[Geser ke Baris Berikutnya]",
    "  F --> C",
    "  D -->|Area Kosong / Stuck| G[Smart Scan Crop Terdekat]",
    "  G -->|Ketemu| C",
    "  G -->|Habis / Safety Trigger| H[Pause / Tunggu Tumbuh]",
  ].join("\n");

  const graph = vfp.parseVisualFlowBlock(farmFlow, "mermaid");
  assert.ok(graph && graph.nodes.length === 8, "Should parse all 8 nodes of farming loop");

  const vertLayout = vfp.computeVisualFlowLayout(graph, { direction: "vertical" });
  assert.equal(vertLayout.direction, "vertical");
  const vertFeedback = vertLayout.edges.filter((e) => e.isFeedback);
  assert.equal(vertFeedback.length, 3, "Should detect all 3 upward feedback loops");
  const uniqueLanes = new Set(vertFeedback.map((e) => e.labelX));
  assert.equal(uniqueLanes.size, 3, "Each feedback loop must get its own distinct staggered lane");

  const horizLayout = vfp.computeVisualFlowLayout(graph, { direction: "horizontal" });
  assert.equal(horizLayout.direction, "horizontal");
  assert.ok(horizLayout.width > vertLayout.width, "Horizontal layout should expand horizontally on LR override");

  const canvasSrc =
    fs.readFileSync(path.resolve(root, "components/app/visual-flow-canvas.tsx"), "utf8") +
    "\n" +
    fs.readFileSync(path.resolve(root, "components/app/visual-flow/studio-export.ts"), "utf8");
  assert.ok(canvasSrc.includes("Open Graph"), "Inline chat card must render Open Graph trigger button");
  assert.ok(canvasSrc.includes("/api/local/export-svg"), "SVG export must use native local export route for Tauri desktop");
  assert.ok(canvasSrc.includes("B1 Vignette-Masked Micro-Dots"), "Canvas must render B1 Obsidian Vignette + Micro-Dots background");
  assert.ok(!canvasSrc.includes("Live Source"), "Right-hand Source pane must stay removed for clean full-width graph view");
});
