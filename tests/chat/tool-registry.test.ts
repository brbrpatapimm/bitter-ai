import { expect, it } from "vitest";
import { handleReadFile } from "@/lib/chat/tools/fs-read-tools";
import { handlePresentPlan } from "@/lib/chat/tools/plan-tools";
import { handleMcpTool, handleUnknownTool } from "@/lib/chat/tools/mcp-tools";
import { resolveToolHandler } from "@/lib/chat/tools/registry";

it("preserves built-in dispatch even when an MCP binding uses the same name", () => {
  expect(resolveToolHandler("read_file", true)).toBe(handleReadFile);
  expect(resolveToolHandler("present_plan", false)).toBe(handlePresentPlan);
});

it("uses MCP only for an active binding and handles unknown names explicitly", () => {
  expect(resolveToolHandler("mcp__workspace__list", true)).toBe(handleMcpTool);
  expect(resolveToolHandler("mcp__workspace__list", false)).toBe(handleUnknownTool);
  expect(resolveToolHandler("toString", false)).toBe(handleUnknownTool);
});
