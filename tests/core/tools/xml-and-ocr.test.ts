import { test } from "vitest";
import assert from "node:assert/strict";

test("boss-audit-hardening: XML entity decode in run_command, no-tool ACP vision guard & dual-pass OCR merge", async () => {
  const sg = (await import(
    "@/lib/stream-guard"
  )) as typeof import("@/lib/stream-guard");
  const cliCompat = (await import(
    "@/lib/cli-provider-compat"
  )) as typeof import("@/lib/cli-provider-compat");
  const vd = (await import(
    "@/lib/visual-doc"
  )) as typeof import("@/lib/visual-doc");

  // 1) XML entity decoding in non-code tool parameters (`2>&amp;1` -> `2>&1`) while preserving HTML `&amp;` in write_file
  const cmdParsed = sg.extractFallbackToolCalls(
    `<tool_call><function=run_command><parameter=command>python test.py 2&gt;&amp;1 | Select-Object -First 20</parameter></function></tool_call>`
  );
  assert.equal(cmdParsed.length, 1);
  assert.equal(
    JSON.parse(cmdParsed[0]?.arguments || "{}").command,
    "python test.py 2>&1 | Select-Object -First 20",
    "run_command XML entities must decode cleanly"
  );

  const htmlParsed = sg.extractFallbackToolCalls(
    `<tool_call><function=write_file><parameter=path>index.html</parameter><parameter=content><p>Tom &amp; Jerry &lt;3</p></parameter></function></tool_call>`
  );
  assert.equal(htmlParsed.length, 1);
  assert.equal(
    JSON.parse(htmlParsed[0]?.arguments || "{}").content,
    "<p>Tom &amp; Jerry &lt;3</p>",
    "write_file HTML source entities must NOT be corrupted"
  );

  // 2) No-tools ACP vision sub-calls must inject NO_TOOLS_ACP_DIRECTIVE so agy.exe never tries native run_command
  const visionPrompt = cliCompat.formatMessagesToPrompt(
    [{ role: "user", content: [{ type: "text", text: "Read row 291 in this cropped table image." }] }],
    undefined
  );
  assert.ok(
    visionPrompt.includes("NEVER invoke any native CLI, shell, filesystem, or MCP tools"),
    "No-tools ACP prompt must explicitly forbid native host tool invocation"
  );

  // 3) Dual-pass OCR glitch detection & smart merge
  assert.equal(vd.isSuspiciousOcrLine("ApgK@Wypng"), true, "Swoosh glitch with embedded @ must be flagged suspicious");
  assert.equal(vd.isSuspiciousOcrLine("office@smansa-padang.sch.id"), false, "Valid email must NOT be flagged suspicious");
  assert.equal(vd.isSuspiciousOcrLine("Menjaga Adat, Merawat Syariat"), false, "Clean Indonesian heading must NOT be flagged");
  assert.equal(vd.hasSuspiciousOcrOutput([{ text: "12", x: 10, y: 10, w: 30, h: 20 }]), true, "Sparse OCR page (<25 alnum) must trigger pass-2");

  const merged = vd.mergeDualPassOcrLines(
    [
      { text: "MENJAGA ADAT", x: 100, y: 50, w: 300, h: 40 },
      { text: "ApgK@Wypng", x: 100, y: 120, w: 280, h: 38 },
    ],
    [
      { text: "MENJAGA ADAT", x: 100, y: 50, w: 300, h: 40 },
      { text: "Agama & Budaya", x: 102, y: 118, w: 285, h: 40 },
      { text: "Padang 2026", x: 100, y: 240, w: 220, h: 32 },
    ]
  );
  assert.equal(merged.length, 3, "Dual-pass merge must preserve clean lines, fix glitch line, and recover missed line");
  assert.equal(merged[0]?.text, "MENJAGA ADAT");
  assert.equal(merged[1]?.text, "Agama & Budaya");
  assert.equal(merged[2]?.text, "Padang 2026");
});
