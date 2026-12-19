import fs from "node:fs";
import path from "node:path";
import { extractFallbackToolCalls } from "@/lib/stream-guard";
import { normalizeToolCalls } from "@/lib/stream-guard";
import { checkHtmlInlineScriptSyntax } from "@/lib/lsp-diagnostics";
import { getFileDiagnostics } from "@/lib/lsp-diagnostics";
import { invalidateDiagnosticsCache } from "@/lib/lsp-diagnostics";
import { collectSafeLeadingParallelCalls } from "@/lib/chat/parallel-tools";
import { runBoundedParallel } from "@/lib/chat/parallel-tools";
import type { ArenaCase, ArenaWorkspace } from "../arena-types";

export function buildGatewayAndToolsCases({ tmpDataDir }: ArenaWorkspace): ArenaCase[] {
  return [
    {
      id: "AR-QW-01",
      pillar: "Boss Stress Hardening",
      name: "Direct node --check inline diagnostics catches .mjs syntax errors fast (<800ms) & clears after fix",
      run: async () => {
        const dir = path.join(tmpDataDir, "qw-mjs");
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, "broken.mjs");
        fs.writeFileSync(file, "export function bad(x) {\n  return x + ;\n}\n", "utf8");
        const badRes = await getFileDiagnostics(file, dir);
        fs.writeFileSync(file, "export function ok(x) {\n  return x + 1;\n}\n", "utf8");
        invalidateDiagnosticsCache(file, dir);
        const goodRes = await getFileDiagnostics(file, dir);
        return (
          !badRes.ok &&
          badRes.diagnostics.length >= 1 &&
          badRes.diagnostics[0]?.source === "node-syntax" &&
          (badRes.durationMs ?? 9999) < 800 &&
          goodRes.ok &&
          goodRes.diagnostics.length === 0
        );
      },
    },
    {
      id: "AR-QW-02",
      pillar: "Boss Stress Hardening",
      name: "In-process V8 HTML inline <script> diagnostics catches syntax errors (<50ms) with accurate line number",
      run: () => {
        const html = [
          "<!doctype html>",
          "<html>",
          "<body>",
          '<script type="application/json">{"not": "js"}</script>',
          "<script>",
          "  const x = 1;",
          "  function broken( {",
          "    return x;",
          "  }",
          "</script>",
          "</body>",
          "</html>",
        ].join("\n");
        const t0 = Date.now();
        const diags = checkHtmlInlineScriptSyntax(html, "C:\\proj\\index.html");
        const elapsed = Date.now() - t0;
        const clean = checkHtmlInlineScriptSyntax(
          "<html><script>const ok = 42;</script></html>",
          "C:\\proj\\ok.html"
        );
        return (
          diags.length === 1 &&
          diags[0]?.source === "html-script" &&
          diags[0]?.line >= 6 &&
          elapsed < 50 &&
          clean.length === 0
        );
      },
    },
    {
      id: "AR-QW-03",
      pillar: "Boss Stress Hardening",
      name: "Direct python -m py_compile inline diagnostics catches syntax errors without PowerShell boot lag",
      run: async () => {
        const dir = path.join(tmpDataDir, "qw-py");
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, "bad_mod.py");
        fs.writeFileSync(file, "def broken(x):\n    if x > 0\n        return x\n", "utf8");
        const badRes = await getFileDiagnostics(file, dir);
        if (badRes.summary.includes("unavailable")) return true;
        fs.writeFileSync(file, "def good(x):\n    if x > 0:\n        return x\n", "utf8");
        const goodRes = await getFileDiagnostics(file, dir);
        return (
          !badRes.ok &&
          badRes.diagnostics.length >= 1 &&
          badRes.diagnostics[0]?.line === 2 &&
          goodRes.ok &&
          goodRes.diagnostics.length === 0
        );
      },
    },
    {
      id: "AR-QW-04",
      pillar: "Guardrails & State",
      name: "Parallel read-only scheduler skips update_plan, runs reads concurrently & stops strictly at mutating barriers",
      run: async () => {
        const calls = [
          { id: "c0", name: "update_plan", arguments: "{}" },
          { id: "c1", name: "read_file", arguments: '{"path":"a.ts"}' },
          { id: "c2", name: "search_code", arguments: '{"query":"foo"}' },
          { id: "c3", name: "lsp_diagnostics", arguments: '{"path":"a.ts"}' },
          { id: "c4", name: "edit_file", arguments: '{"path":"a.ts","target":"x","replacement":"y"}' },
          { id: "c5", name: "read_file", arguments: '{"path":"a.ts"}' },
        ];
        const safe = collectSafeLeadingParallelCalls(calls);
        let maxConcurrent = 0;
        let active = 0;
        const t0 = Date.now();
        await runBoundedParallel(
          [1, 2, 3, 4].map(() => async () => {
            active++;
            if (active > maxConcurrent) maxConcurrent = active;
            await new Promise((r) => setTimeout(r, 40));
            active--;
          }),
          4
        );
        const elapsed = Date.now() - t0;
        return (
          safe.map((c) => c.id).join(",") === "c1,c2,c3" &&
          !safe.some((c) => c.id === "c5") &&
          maxConcurrent >= 3 &&
          elapsed < 150
        );
      },
    },
    {
      id: "AR-QW-05",
      pillar: "ACP & Stream Bridge",
      name: "XML write_file parser recovers native-DSL ',Overwrite:true,Path:...' tail drift on huge files",
      run: () => {
        const drifted =
          `<tool_call><function=write_file><parameter=content>export const x = 42;\n,Overwrite:true,Path:C:\\proj\\physics.mjs}`;
        const calls = normalizeToolCalls(extractFallbackToolCalls(drifted));
        const a = JSON.parse(calls[0]?.arguments || "{}");
        return (
          calls.length === 1 &&
          calls[0]?.name === "write_file" &&
          a.path === "C:\\proj\\physics.mjs" &&
          a.content.trim() === "export const x = 42;"
        );
      },
    },
  ];
}
