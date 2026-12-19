import { test } from "vitest";
import assert from "node:assert/strict";

test("high-iq-harness: keeps core prompt lean & attaches deterministic suggestedRecovery hints on tool failures", async () => {
  const hiq = (await import(
    "@/lib/harness-iq"
  )) as typeof import("@/lib/harness-iq");

  const prompt = hiq.buildHighIqLocalSystemPrompt({
    localCwd: "C:\\demo\\workspace",
    controlDeviceAuthorized: true,
    hasEnabledSkills: true,
    autoSubagentsEnabled: true,
  });
  assert.ok(prompt.length < 2900, `Expected lean core prompt (<2900 chars), got ${prompt.length}`);
  assert.ok(!/(^|[\s`])\/plan\b/i.test(prompt), "Core prompt must never include literal /plan");

  const discordHint = hiq.withToolRecovery(
    "control_app",
    { action: "window", window_action: "close", app: "discord" },
    { ok: false, error: "Could not close window" }
  );
  assert.ok(discordHint.suggestedRecovery?.includes("Stop-Process"), "Tray app failure must suggest PowerShell Stop-Process");

  const psHint = hiq.withToolRecovery(
    "run_command",
    { command: "npm run lint && npm test" },
    { exitCode: 1, output: "The token '&&' is not a valid statement separator" }
  );
  assert.ok(psHint.suggestedRecovery?.includes("Replace '&&' with ';'"));

  const editHint = hiq.withToolRecovery(
    "edit_file",
    { path: "src/app.ts" },
    { ok: false, error: "Target content does not match" }
  );
  assert.ok(editHint.suggestedRecovery?.includes("read_file('src/app.ts')"));

  const okNoHint = hiq.withToolRecovery("run_command", { command: "node -v" }, { exitCode: 0, output: "v22.0.0" });
  assert.equal(okNoHint.suggestedRecovery, undefined, "Successful command must not attach recovery noise");

  // Regression: exact quoted entity rejects lookalike ("Salman Khan" for "Salman Chan")
  const wt = (await import(
    "@/lib/web-tools"
  )) as typeof import("@/lib/web-tools");
  const vn = (await import(
    "@/lib/vane-search"
  )) as typeof import("@/lib/vane-search");
  const sg = (await import(
    "@/lib/stream-guard"
  )) as typeof import("@/lib/stream-guard");

  assert.equal(
    wt.isResultSetRelevant('"Salman Chan"', [
      {
        title: "Salman Khan confirms Maatrubhumi release",
        url: "https://example.com/salman-khan",
        snippet: "Bollywood star Salman Khan announces new movie",
        source: "google-news",
      },
    ]),
    false,
    "Quoted 'Salman Chan' must strictly reject 'Salman Khan' lookalike articles"
  );

  const cls = vn.classifyVaneQuery(
    'deep research cari tentang nama orang "Salman Chan" kalau sudah bertemu kasi link nya juga'
  );
  assert.equal(cls.language, "id", "Indonesian prompt starting with 'deep research' must detect language 'id'");
  const fups = vn.buildVaneFollowUpQuestions(
    'deep research cari tentang nama orang "Salman Chan" kalau sudah bertemu kasi link nya juga',
    cls.sources,
    cls.language
  );
  assert.ok(fups.length === 3 && fups.every((q) => q.includes("Salman Chan")), "Person follow-ups must focus cleanly on Salman Chan");
  assert.ok(!fups.some((q) => /pros, cons|kalau sudah/i.test(q)), "Follow-ups must not use English pros/cons or truncated filler");

  // Symmetric English entity follow-up check (no ID-only bias)
  const enCls = vn.classifyVaneQuery('deep research who is "Ada Lovelace" and include links');
  assert.equal(enCls.language, "en");
  const enFups = vn.buildVaneFollowUpQuestions(
    'deep research who is "Ada Lovelace" and include links',
    enCls.sources,
    enCls.language
  );
  assert.ok(
    enFups.length === 3 &&
    enFups.every((q) => q.includes("Ada Lovelace")) &&
    !enFups.some((q) => /pros, cons/i.test(q)),
    "English person/entity follow-ups must be symmetric and natural"
  );

  assert.equal(
    sg.looksLikePassiveDeferral(
      "Saya bisa membuka situs-situs itu satu per satu dan mencari URL artikel aslinya. Jika Anda mau, beri tahu saya konteks orangnya.",
      'deep research cari tentang nama orang "Salman Chan" kasi link nya juga'
    ),
    true,
    "Reversed deferral ('Saya bisa ... Jika Anda mau') must also be caught"
  );
});
