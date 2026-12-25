import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeToolCalls } from "@/lib/stream-guard/tool-normalizer";
import { extractImplicitUserQuestion } from "@/lib/stream-guard/turn-detectors";
import { matchAutoTriggeredSkills } from "@/lib/skills/matcher";
import { readSessionRecoverySnapshot } from "@/lib/chat/session-recovery";
import { matchDirectDesktopFastPath } from "@/lib/automation/fast-path";
import type { InstalledSkill } from "@/lib/skills/types";

describe("QA Round 1 bug batch regressions", () => {
  it("R1-BUG-08: tool-normalizer preserves missing content instead of fabricating empty string and maps aliases", () => {
    const missing = normalizeToolCalls([
      { id: "c1", name: "write_file", arguments: JSON.stringify({ path: "ttl-limiter.js" }) },
    ]);
    const missingArgs = JSON.parse(missing[0].arguments) as Record<string, unknown>;
    expect(missingArgs.path).toBe("ttl-limiter.js");
    expect("content" in missingArgs).toBe(false);

    const aliased = normalizeToolCalls([
      { id: "c2", name: "write_to_file", arguments: JSON.stringify({ path: "a.js", contents: "export const a = 1;" }) },
    ]);
    const aliasedArgs = JSON.parse(aliased[0].arguments) as Record<string, unknown>;
    expect(aliasedArgs.content).toBe("export const a = 1;");

    const explicitEmpty = normalizeToolCalls([
      { id: "c3", name: "write_file", arguments: JSON.stringify({ path: ".gitkeep", content: "" }) },
    ]);
    const emptyArgs = JSON.parse(explicitEmpty[0].arguments) as Record<string, unknown>;
    expect(emptyArgs.content).toBe("");
  });

  it("R1-BUG-07: single-word non-builtin UI skills like 'type' do not falsely auto-trigger on coding prompts", () => {
    const skills: InstalledSkill[] = [
      {
        id: "user:type",
        slug: "type",
        name: "taste-style-type",
        description: "Use for type directions in Taste Skill and pages led by lettering.",
        sourceKind: "bitter",
        sourceLabel: "Bitter AI",
        removable: true,
        filePath: "skills/type/SKILL.md",
        enabled: true,
        content: "# Typography",
      },
    ];
    const hits = matchAutoTriggeredSkills(
      'Build a zero-dependency Node.js ESM module with "type": "module" and TypeError validation',
      skills,
      3,
      "",
      { turnMode: "coding" }
    );
    expect(hits.map((s) => s.slug)).not.toContain("type");
  });

  it("R1-BUG-01..05: runtime replies, confirmation options, queue errors, and actions error are English", () => {
    const play = matchDirectDesktopFastPath("play");
    expect(play?.formatReply({ ok: true, title: "Demo" })).toBe("Done. Playing **Demo**.");
    expect(play?.formatReply({ ok: true })).toBe("Done. Media playback started.");

    const q = extractImplicitUserQuestion("Apakah kamu mau lanjutkan perubahan ini?");
    expect(q?.[0]?.options).toEqual(["Yes, proceed (Recommended)", "No / Cancel"]);

    const root = process.cwd();
    const filesToCheck = [
      "lib/automation/fast-path.ts",
      "lib/prompt-queue-store.ts",
      "app/api/conversations/[id]/actions/route.ts",
      "lib/stream-guard/turn-detectors.ts",
      "lib/skills/builtins.ts",
    ];
    const forbidden =
      /\b(Selesai\.|dinaikkan|diturunkan|di-pause|Item antrean tidak ditemukan|Prompt terlalu panjang|Prompt tidak boleh kosong|SQLite tidak tersedia|Antrean penuh|Cakupan perubahan file|Ya, lanjutkan|Ya, tutup sekarang|Ya, hapus sekarang|Tidak \/ Batal|Aktifkan Brave CDP sekarang|Python belum terinstall)\b/;
    for (const rel of filesToCheck) {
      const content = fs.readFileSync(path.join(root, rel), "utf8");
      expect(forbidden.test(content), `Found Indonesian copy in ${rel}`).toBe(false);
    }
  });

  it("R1-BUG-06: session recovery handles UTF-8 BOM prefixed JSON without corruption", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-bom-"));
    try {
      const convId = "bom-test-conv";
      const recDir = path.join(tmpDir, "session-recovery");
      fs.mkdirSync(recDir, { recursive: true });
      const payload = {
        schemaVersion: 1,
        conversationId: convId,
        branchLineage: [convId],
        processedEventIds: [],
        checkpoints: [],
        pendingOperations: [],
        updatedAt: Date.now(),
      };
      fs.writeFileSync(
        path.join(recDir, `${convId}.json`),
        `\uFEFF${JSON.stringify(payload)}`,
        "utf8"
      );
      const res = readSessionRecoverySnapshot(convId, tmpDir);
      expect(res.corrupted).toBe(false);
      expect(res.snapshot.conversationId).toBe(convId);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("R1-BUG-09..10: goals route rejects invalid UUIDs with 400 and doctor avoids cloud label on local runtime", () => {
    const root = process.cwd();
    const goalsRoute = fs.readFileSync(path.join(root, "app/api/goals/route.ts"), "utf8");
    expect(goalsRoute).toContain("!parsed.success || !UUID_RE.test(parsed.data)");
    expect(goalsRoute).toContain("if (!UUID_RE.test(data.conversationId))");

    const doctorRoute = fs.readFileSync(path.join(root, "app/api/doctor/route.ts"), "utf8");
    expect(doctorRoute).toContain("isLocalDesktopRuntime()");
    expect(doctorRoute).toContain("(no workspace selected)");

    const writeTool = fs.readFileSync(path.join(root, "lib/chat/tools/write-file-tool.ts"), "utf8");
    expect(writeTool).toContain("isEmptyNewFileWrite");
  });
});
