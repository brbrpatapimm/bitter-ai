import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readJsonFileSync, stripUtf8Bom } from "@/lib/local-fs/json-file";
import { GET as mcpGET } from "@/app/api/mcp/route";
import { BITTER_APP_VERSION } from "@/lib/app-version";

describe("QA Round 2 bug batch regressions", () => {
  it("R2-BUG-09: shared readJsonFileSync strips UTF-8 BOM cleanly", () => {
    expect(stripUtf8Bom('\uFEFF{"ok":true}')).toBe('{"ok":true}');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-json-bom-"));
    try {
      const fp = path.join(tmpDir, "cfg.json");
      fs.writeFileSync(fp, '\uFEFF{"version":2,"items":["a"]}', "utf8");
      const parsed = readJsonFileSync<{ version: number; items: string[] }>(fp);
      expect(parsed).toEqual({ version: 2, items: ["a"] });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("R2-BUG-04: /api/mcp reports BITTER_APP_VERSION instead of stale 0.1.0", async () => {
    vi.stubEnv("BITTER_LOCAL_MODE", "1");
    try {
      const res = await mcpGET(
        new Request("http://127.0.0.1:3000/api/mcp", {
          headers: { host: "127.0.0.1:3000" },
        })
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { version: string };
      expect(body.version).toBe(BITTER_APP_VERSION);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("R2-BUG-01..08: source invariants for English sweep, UUID 400, automations validation, and local path guards", () => {
    const root = process.cwd();

    const wa = fs.readFileSync(path.join(root, "lib/browser/whatsapp-send.ts"), "utf8");
    expect(/(Ditemukan \$\{|tidak ditemukan di WhatsApp Web)/i.test(wa)).toBe(false);

    const queue = fs.readFileSync(path.join(root, "app/api/prompt-queue/route.ts"), "utf8");
    expect(queue).toContain("!convParsed.success || !UUID_RE.test(convParsed.data)");
    expect(queue).toContain("if (!UUID_RE.test(data.conversationId))");

    const autos = fs.readFileSync(path.join(root, "app/api/automations/route.ts"), "utf8");
    expect(autos).toContain("intervalMinutes must be a finite number between 5 and 10080");
    expect(autos).toContain('if (!updated) return NextResponse.json({ error: "Automation not found" }, { status: 404 });');
    expect(autos).toContain('if (!deleted) return NextResponse.json({ error: "Automation not found" }, { status: 404 });');

    const localSearch = fs.readFileSync(path.join(root, "app/api/local/search/route.ts"), "utf8");
    expect(localSearch).toContain('{ error: "Directory not found", items: [] }, { status: 404 }');
    expect(localSearch).toContain("isSensitiveHostConfigDir(rootDir)");

    const localFiles = fs.readFileSync(path.join(root, "app/api/local/files/route.ts"), "utf8");
    expect(localFiles).toContain('{ error: "Directory not found" }, { status: 404 }');
    expect(localFiles).toContain("isSensitiveHostConfigDir(effectiveCwd)");

    const wsHealth = fs.readFileSync(path.join(root, "app/api/local/workspace-health/route.ts"), "utf8");
    expect(wsHealth).toContain("isSensitiveHostConfigDir(cwd)");

    const board = fs.readFileSync(path.join(root, "app/api/workforce/board/route.ts"), "utf8");
    expect(board).toContain("Math.min(200, Math.floor(parsedLimit))");
    expect(board).toContain("Number.isFinite(rawRev)");
  });
});
