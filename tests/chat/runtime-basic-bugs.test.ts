import { afterEach, describe, expect, test } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildPartialAssistantContent, hasSubstantiveProgress } from "@/lib/model-failover";
import { extractFallbackToolCalls, extractImplicitUserQuestion } from "@/lib/stream-guard";
import { inspectTurnPatchEvidence } from "@/lib/chat/turn-outcome/evidence";
import type { AgentToolItem } from "@/lib/types";

describe("Chat runtime basic bugs regression suite (from real session 071046dd)", () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    while (tmpDirs.length > 0) {
      const d = tmpDirs.pop()!;
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  test("does not leak live_update into interrupted partial assistant messages", () => {
    const tools = [{ kind: "live_update" }, { kind: "skills_used" }];
    expect(hasSubstantiveProgress("", tools)).toBe(false);
    const partial = buildPartialAssistantContent("", tools, "Interrupted by gateway error.", [
      { title: "Audit plan.md", status: "done" },
      { title: "Build UI references", status: "pending" },
    ]);
    expect(partial).not.toContain("live_update");
    expect(partial).toContain("Completed: Audit plan.md");
    expect(partial).toContain("Remaining: Build UI references");
  });

  test("extractImplicitUserQuestion triggers on Markdown-bold question with 5 numbered options", () => {
    const reply = [
      "## Rancangan UI-UXplan.md",
      "",
      "**Arah visual mana yang kamu inginkan?**",
      "",
      "1. **Modern Civic Minimalist (Recommended)** — profesional, bersih.",
      "2. Premium SaaS — seperti Linear.",
      "3. Swiss Editorial — tegas dan khas.",
      "4. Community Friendly — hangat dan humanis.",
      "5. Eksplorasi kelima desain terlebih dahulu.",
    ].join("\n");

    const qs = extractImplicitUserQuestion(reply);
    expect(qs).not.toBeNull();
    expect(qs).toHaveLength(1);
    expect(qs![0].question).toBe("Arah visual mana yang kamu inginkan?");
    expect(qs![0].options).toHaveLength(5);
    expect(qs![0].options[0]).toContain("Modern Civic Minimalist");
  });

  test("extractFallbackToolCalls parses unquoted parameter name, inline JSON body, and direct child tags", () => {
    const unquoted = extractFallbackToolCalls(
      "<tool_call><function=read_skill><parameter name=name>taste-skill</parameter></function></tool_call>"
    );
    expect(unquoted).toHaveLength(1);
    expect(JSON.parse(unquoted[0].arguments)).toEqual({ name: "taste-skill" });

    const jsonBody = extractFallbackToolCalls(
      '<tool_call><function=edit_file>{"path":"plan.md","target":"v1","replacement":"v2"}</function></tool_call>'
    );
    expect(jsonBody).toHaveLength(1);
    expect(JSON.parse(jsonBody[0].arguments)).toEqual({
      path: "plan.md",
      target: "v1",
      replacement: "v2",
    });

    const childTags = extractFallbackToolCalls(
      "<tool_call><function=write_file><path>wireframe.html</path><content><h1>OK</h1></content></function></tool_call>"
    );
    expect(childTags).toHaveLength(1);
    expect(JSON.parse(childTags[0].arguments)).toEqual({
      path: "wireframe.html",
      content: "<h1>OK</h1>",
    });
  });

  test("inspectTurnPatchEvidence detects verified disk edits applied via run_command after write_file guard rejection", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-shell-edit-"));
    tmpDirs.push(dir);
    const planPath = path.join(dir, "plan.md");
    fs.writeFileSync(planPath, "# Plan v2 (edited via shell)\n", "utf8");

    const items: AgentToolItem[] = [
      {
        id: "wf-1",
        kind: "write_file",
        path: planPath,
        originalContent: "# Plan v1\n",
        proposedContent: "# Plan v2\n",
        status: "rejected",
      },
      {
        id: "cmd-1",
        kind: "run_command",
        command: "Set-Content plan.md",
        allowed: true,
        status: "executed",
        exitCode: 0,
      },
    ];
    const inspected = inspectTurnPatchEvidence(items, dir, true);
    expect(inspected.manifest.effectiveAppliedPaths).toEqual([planPath]);
    expect(inspected.manifest.rejectedPaths).toEqual([]);

    // Negative control: if disk bytes did NOT change, stays empty (no false applied)
    fs.writeFileSync(planPath, "# Plan v1\n", "utf8");
    const unchanged = inspectTurnPatchEvidence(items, dir, true);
    expect(unchanged.manifest.effectiveAppliedPaths).toEqual([]);
    expect(unchanged.manifest.rejectedPaths).toEqual([planPath]);
  });
});
