import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listGoalStates, readGoalState } from "@/lib/chat/goal-store";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-sprint-a-"));

afterAll(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Windows temp cleanup tolerance
  }
});

describe("Sprint A: 100% English UI & /goal hardening", () => {
  it("strips UTF-8 BOM gracefully when reading persisted goal JSON files", () => {
    const goalsDir = path.join(tmpDir, "goals");
    fs.mkdirSync(goalsDir, { recursive: true });
    const convId = "bom-conv-1";
    const payload = JSON.stringify({
      schemaVersion: 1,
      goalId: "goal_bom_1",
      conversationId: convId,
      objective: "Verify BOM tolerance",
      status: "paused",
      round: 2,
      maxRounds: 6,
      stepsPerRound: 24,
      roundWallClockMs: 1200000,
      autoContinue: true,
      totalSteps: 10,
      totalToolCalls: 8,
      totalRoundsCompleted: 1,
      startedAt: "2026-12-26T00:00:00.000Z",
      updatedAt: "2026-12-26T00:00:00.000Z",
      finishedAt: null,
      lastProgressSummary: "",
      lastVerificationStatus: "pending",
      lastCheckpointId: null,
      lastContinuationReason: "Paused",
      lastOutcomeSignature: "",
      stallCount: 0,
      consecutiveLoopBreakers: 0,
      history: [],
      touchedFiles: [],
      limitations: [],
    });
    fs.writeFileSync(path.join(goalsDir, `${convId}.goal.json`), `\uFEFF${payload}`, "utf8");

    const loaded = readGoalState(convId, tmpDir);
    expect(loaded).not.toBeNull();
    expect(loaded?.status).toBe("paused");
    expect(loaded?.round).toBe(2);
    expect(listGoalStates(tmpDir).some((g) => g.conversationId === convId)).toBe(true);
  });

  it("contains zero hardcoded Indonesian UI strings across updated Sprint A files", () => {
    const root = process.cwd();
    const files = [
      "components/app/chat/undo-dialog.tsx",
      "components/app/chat/undo-preview-panel.tsx",
      "components/app/shell/use-conversation-undo.ts",
      "components/app/shell/shell-main-pane.tsx",
      "components/app/chat/use-chat-composer.ts",
      "lib/chat/manual-compaction.ts",
      "lib/chat/complete-tool-step.ts",
      "components/app/goal-status-banner.tsx",
    ];
    const forbidden =
      /\b(Gagal memuat pratinjau|Percakapan dikembalikan|Undo selesai|Gagal undo|Konteks sesi berhasil dipadatkan|Silakan pilih opsi|Jelaskan bagian ini|Konfirmasi mau tutup|Lanjutkan dari progres terakhir|Batal|Memproses\.\.\.)\b/i;
    for (const rel of files) {
      const content = fs.readFileSync(path.join(root, rel), "utf8");
      expect(forbidden.test(content), `Found Indonesian copy in ${rel}`).toBe(false);
    }
    const controlApp = fs.readFileSync(path.join(root, "lib/chat/tools/control-app-tool.ts"), "utf8");
    expect(/(Konfirmasi mau tutup|Konfirmasi aksi pada|Ya, tutup|Ya, lanjutkan|Batal —)/i.test(controlApp)).toBe(false);
  });
});
