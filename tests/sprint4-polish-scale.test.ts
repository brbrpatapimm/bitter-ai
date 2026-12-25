import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { STDIO_LSP_SPECS } from "@/lib/lsp/types";
import {
  approveActionProposal,
  computeArgsDigest,
  evaluateDeterministicActionPolicy,
  executeApprovedAction,
  getActionProposal,
  listActionAuditLog,
  listActionProposals,
  listActionReceipts,
  proposeAndReviewAction,
} from "@/lib/workforce/action-reviewer";

describe("Sprint 4 polish & scale (P2-1, P2-3, P0-6, P0-7, P2-4)", () => {
  it("P2-3: configures multi-language stdio LSP presets for Python (with ruff fallback), Rust, and Go", () => {
    expect(STDIO_LSP_SPECS[".py"]?.map((s) => s.bin)).toEqual([
      "basedpyright-langserver",
      "pyright-langserver",
      "ruff",
    ]);
    expect(STDIO_LSP_SPECS[".rs"]?.map((s) => s.bin)).toEqual(["rust-analyzer"]);
    expect(STDIO_LSP_SPECS[".go"]?.map((s) => s.bin)).toEqual(["gopls"]);
  });

  it("P0-6: splits action-reviewer into focused <350 LOC modules while preserving all public exports", () => {
    const exported = [
      approveActionProposal,
      computeArgsDigest,
      evaluateDeterministicActionPolicy,
      executeApprovedAction,
      getActionProposal,
      listActionAuditLog,
      listActionProposals,
      listActionReceipts,
      proposeAndReviewAction,
    ];
    expect(exported.every((fn) => typeof fn === "function")).toBe(true);

    const base = path.resolve(process.cwd(), "lib/workforce");
    for (const file of [
      "action-reviewer.ts",
      "action-review-store.ts",
      "action-review-policy.ts",
      "action-review-exec.ts",
    ]) {
      const full = path.join(base, file);
      expect(fs.existsSync(full)).toBe(true);
      const loc = fs.readFileSync(full, "utf8").split(/\r?\n/).length;
      expect(loc).toBeLessThan(350);
    }
  });

  it("P0-7: moves root logo under docs/assets, removes scratch UI ref image, and adds harness guide", () => {
    const root = process.cwd();
    expect(fs.existsSync(path.join(root, "docs/assets/bitter-logo.png"))).toBe(true);
    expect(fs.existsSync(path.join(root, "Bitter Logo.png"))).toBe(false);
    expect(fs.existsSync(path.join(root, "referensi UI.avif"))).toBe(false);
    expect(fs.existsSync(path.join(root, "docs/CONTRIBUTING_HARNESS.md"))).toBe(true);
    expect(fs.readFileSync(path.join(root, "README.md"), "utf8")).toContain("./docs/assets/bitter-logo.png");
  });

  it("P2-1 & P2-4: eliminates duplicate sidebar Search button, caps badges at 99+, and wires static guards", () => {
    const root = process.cwd();
    const sidebar = fs.readFileSync(path.join(root, "components/app/sidebar.tsx"), "utf8");
    expect(sidebar).not.toContain("<Search ");
    expect(sidebar).toContain('99+');

    const header = fs.readFileSync(path.join(root, "components/app/chat/chat-header.tsx"), "utf8");
    expect(header).toContain("max-w-[45vw] truncate");
    expect(header).toContain('title={activeConversation?.title || "New conversation"}');

    const verifyCore = fs.readFileSync(path.join(root, "scripts/verify-core.ts"), "utf8");
    expect(verifyCore).toContain("@ts-ignore");
    expect(verifyCore).toContain("FORBIDDEN_CORE_IMPORT_RE");
  });
});
