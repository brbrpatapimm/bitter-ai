import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { root } from "@/tests/core/helpers/source";

test("v0.4.11 resizable panel stability: deterministic group/panel/handle IDs and panel orders", async () => {
  const wsSrc = fs.readFileSync(path.resolve(root, "components/app/shell/workspace-panels.tsx"), "utf8");
  assert.ok(wsSrc.includes('id="bitter-workspace-panels"'), "ResizablePanelGroup must have deterministic id");
  assert.ok(wsSrc.includes('id="bitter-panel-sidebar"') && wsSrc.includes("order={1}"), "Sidebar panel must have id + order=1");
  assert.ok(wsSrc.includes('id="bitter-panel-main"') && wsSrc.includes("order={2}"), "Main panel must have id + order=2");
  assert.ok(wsSrc.includes('id="bitter-panel-editor"') && wsSrc.includes("order={3}"), "Editor panel must have id + order=3");
  const resSrc = fs.readFileSync(path.resolve(root, "components/ui/resizable.tsx"), "utf8");
  assert.ok(resSrc.includes('id = "bitter-panel-group"'), "ResizablePanelGroup must provide safe deterministic default id");
});
