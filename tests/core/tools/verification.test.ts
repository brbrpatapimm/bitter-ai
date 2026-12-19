import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("auto-verify-and-self-talk: skips unrelated Python stack on .luau/.md edits, compiles exact .py files, & strips meta self-talk", async () => {
  const pi = (await import(
    "@/lib/project-intel"
  )) as typeof import("@/lib/project-intel");
  const sg = (await import(
    "@/lib/stream-guard"
  )) as typeof import("@/lib/stream-guard");
  const mf = (await import(
    "@/lib/model-failover"
  )) as typeof import("@/lib/model-failover");
  const cp = (await import(
    "@/lib/command-policy"
  )) as typeof import("@/lib/command-policy");

  const tmpPyDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-py-verify-"));
  try {
    // Simulate Downloads folder containing a stray requirements.txt while user edits .luau / README.md
    fs.writeFileSync(path.join(tmpPyDir, "requirements.txt"), "requests\n", "utf8");
    const skipRes = await pi.runProjectVerification(tmpPyDir, "auto", {
      touchedPaths: ["C:\\AppData\\Local\\Real\\scripts\\MCP\\SimpleElegantUI.luau", path.join(tmpPyDir, "README.md")],
    });
    assert.equal(skipRes.status, "skipped");
    assert.equal(skipRes.ok, true, `Auto-verify must skip unrelated Python stack on .luau/.md edits (got: ${skipRes.output})`);
    assert.ok(/no recognized package manager\/test runner/i.test(skipRes.output));

    // When an actual .py file IS edited inside cwd, compile that exact file cleanly (never `py_compile .`)
    const goodPy = path.join(tmpPyDir, "app.py");
    fs.writeFileSync(goodPy, "def ok():\n    return 42\n", "utf8");
    const goodRes = await pi.runProjectVerification(tmpPyDir, "auto", { touchedPaths: [goodPy] });
    assert.equal(goodRes.status, "passed");
    assert.equal(goodRes.ok, true, `Valid touched .py file must verify cleanly: ${goodRes.output}`);
    assert.ok(!goodRes.command.endsWith("py_compile ."), "Must NEVER run broken `python -m py_compile .` on a directory");

    const badPy = path.join(tmpPyDir, "broken.py");
    fs.writeFileSync(badPy, "def broken(:\n    pass\n", "utf8");
    const badRes = await pi.runProjectVerification(tmpPyDir, "auto", { touchedPaths: [badPy] });
    assert.equal(badRes.status, "failed");
    assert.equal(badRes.ok, false, "Invalid touched .py file must still be caught");
  } finally {
    fs.rmSync(tmpPyDir, { recursive: true, force: true });
  }

  // Meta self-talk stripping
  const leaked = "Oops, remove that extra ``! Let's send cleanly.\n\n\nAha — wait: remove that stray `` at the end! Let's send cleanly.";
  assert.equal(sg.stripMetaSelfTalk(leaked), "", "Meta self-talk scratchpad lines must be stripped completely");
  assert.equal(
    sg.stripMetaSelfTalk("Oops, remove that extra ``! Let's send cleanly.\n\nScript siap dipakai."),
    "Script siap dipakai.",
    "Real user-facing content after stripped self-talk must be preserved"
  );
  const partialClean = mf.buildPartialAssistantContent(
    leaked,
    [{ kind: "write_file", path: "SimpleElegantUI.luau", status: "applied" }],
    "Stopped by user."
  );
  assert.ok(!partialClean.includes("Oops, remove"), "Partial checkpoint must not leak self-talk lines");
  assert.ok(partialClean.includes("SimpleElegantUI.luau"), "Partial checkpoint must fall back to clean tool summary");

  // Command-too-long policy allows medium verification scripts (<=24KB) and blocks >24KB with edit_file hint
  assert.equal(cp.evaluateLocalCommandPolicy("echo " + "x".repeat(18_000)).allowed, true, "18KB verification script must be allowed");
  const tooLong = cp.evaluateLocalCommandPolicy("x".repeat(25_000));
  assert.equal(tooLong.allowed, false);
  assert.ok(tooLong.reason?.includes("edit_file"), "Oversized command denial must direct model to edit_file");

  // DB tool_calls compactor prevents multi-MB base64 image_preview blobs from silently failing Supabase insert
  const hugeItems = [
    { kind: "plan", steps: [{ title: "Build landing page", status: "done" }] },
    { kind: "image_preview", id: "p1", dataUrl: "data:image/jpeg;base64," + "A".repeat(900_000) },
    { kind: "image_preview", id: "p2", dataUrl: "data:image/jpeg;base64," + "B".repeat(900_000) },
    { kind: "image_preview", id: "p3", dataUrl: "data:image/jpeg;base64," + "C".repeat(900_000) },
    { kind: "image_preview", id: "p4", dataUrl: "data:image/jpeg;base64," + "D".repeat(900_000) },
    { kind: "image_preview", id: "p5_small", dataUrl: "data:image/jpeg;base64," + "E".repeat(40_000) },
    { kind: "write_file", id: "w1", path: "C:\\TesTis\\index.html", originalContent: "ORIG", proposedContent: "V1", status: "applied" },
    { kind: "write_file", id: "w2", path: "C:\\TesTis\\index.html", originalContent: "V1", proposedContent: "V2_FINAL", status: "applied" },
    { kind: "follow_up_chips", id: "c1", chips: [{ label: "Next", prompt: "Next" }] },
  ];
  const compactedDb = mf.compactToolItemsForDb(hugeItems, { maxTotalChars: 420_000 });
  assert.ok(JSON.stringify(compactedDb).length <= 420_000, "Compacted DB tool_calls must stay <= 420KB");
  const keptWrites = compactedDb.filter((x) => x.kind === "write_file");
  assert.equal(keptWrites.length, 1, "Repeated write_file entries for same path must deduplicate");
  assert.equal(keptWrites[0]?.originalContent, "ORIG", "Deduplicated write_file must keep initial originalContent");
  assert.equal(keptWrites[0]?.proposedContent, "V2_FINAL", "Deduplicated write_file must keep latest proposedContent");
  assert.ok(compactedDb.some((x) => x.kind === "plan"), "Plan must survive DB compaction");
  assert.ok(compactedDb.some((x) => x.id === "p5_small"), "Small recent image_preview thumbnail should survive");
  assert.ok(!compactedDb.some((x) => x.id === "p1"), "Oversized 900KB base64 image_preview must be dropped for DB persistence");

  const ultraSlim = mf.compactToolItemsForDb(hugeItems, { maxTotalChars: 120_000, ultraSlim: true });
  assert.ok(ultraSlim.some((x) => x.kind === "write_file" && x.path === "C:\\TesTis\\index.html"), "ultraSlim fallback must still preserve Modified files path");
  assert.ok(!ultraSlim.some((x) => x.kind === "image_preview"), "ultraSlim fallback must drop all base64 previews");
});

test("a Node project with no checker does not count node availability as verification", async () => {
  const { runProjectVerification } = await import("@/lib/project-intel");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-verify-unavailable-"));
  const manifest = path.join(dir, "package.json");
  try {
    fs.writeFileSync(manifest, '{"name":"no-verifier"}');
    const result = await runProjectVerification(dir);
    assert.equal(result.status, "unavailable");
    assert.equal(result.ok, false);
    assert.equal(result.command, "");
  } finally {
    fs.rmSync(manifest, { force: true });
    fs.rmdirSync(dir);
  }
});
