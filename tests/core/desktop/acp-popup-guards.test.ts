import { test } from "vitest";
import * as appAutomation from "@/lib/app-automation";
import assert from "node:assert/strict";

test("acp-slash-and-popup-guard: neutralizes /plan in system prompts & blocks bogus popup on locked /control-device refusal", async () => {
  const cliCompat = (await import(
    "@/lib/cli-provider-compat"
  )) as typeof import("@/lib/cli-provider-compat");
  const streamGuard = (await import(
    "@/lib/stream-guard"
  )) as typeof import("@/lib/stream-guard");

  const sanitized = cliCompat.sanitizeAcpSlashCommands(
    "Audit or /plan — NEVER tell the user to type `/plan` or /goal. Keep https://example.com/plan and /plan/notes.md intact."
  );
  assert.ok(sanitized.includes("Audit or plan-mode"), "Standalone /plan token must be neutralized for ACP");
  assert.ok(sanitized.includes("type `plan-mode`"), "Backticked /plan token must be neutralized for ACP");
  assert.ok(sanitized.includes("or goal-mode."), "Standalone /goal token must be neutralized for ACP");
  assert.ok(!/(^|[\s`])\/plan(?=$|[\s`)"'.,;:!?}\]-])/.test(sanitized), "No bare /plan command token may remain");
  assert.ok(sanitized.includes("https://example.com/plan"), "URLs ending in /plan must be preserved");
  assert.ok(sanitized.includes("/plan/notes.md"), "Subpaths like /plan/notes.md must be preserved");

  const lockedRefusal =
    "Fitur kontrol PC (`/control-device`) sedang terkunci sehingga saya tidak bisa menutup Discord langsung. Silakan kirim ulang dengan perintah `/control-device tutup discord`. Ada hal lain yang mau kamu tutup atau kerjakan?";
  assert.equal(
    streamGuard.extractImplicitUserQuestion(lockedRefusal),
    null,
    "Locked /control-device refusal must NOT emit a bogus ask_auto_ popup"
  );

  const realConfirm = streamGuard.extractImplicitUserQuestion(
    "Aplikasi Discord sedang aktif. Apakah kamu mau saya tutup Discord sekarang?"
  );
  assert.ok(
    realConfirm && realConfirm.length === 1 && realConfirm[0].options.length === 2,
    "Genuine confirmation question must still produce 1-click options"
  );

  // Full Auto-Initiative: desktop app close/open commands route without manual `/control-device`
  assert.equal(
    appAutomation.isPureDesktopControlTurn("tutup discord"),
    true,
    "Plain 'tutup discord' must auto-trigger desktop/CLI control without requiring /control-device"
  );
  assert.equal(
    appAutomation.isPureDesktopControlTurn("matikan spotify"),
    true,
    "Plain 'matikan spotify' must auto-trigger desktop/CLI control"
  );

  // Resume checkpoint must NOT hijack a brand-new user topic after a stopped turn
  const partialMsg = "**Resume checkpoint:**\n- Completed: Launch roblox\n---\n_Partial progress saved. Stopped by user._";
  assert.equal(
    streamGuard.shouldInjectResumeCheckpoint("oke lanjutkan", partialMsg),
    true,
    "Explicit continuation reply must resume the checkpoint"
  );
  assert.equal(
    streamGuard.shouldInjectResumeCheckpoint(
      'oke sekarng buka brave dan buat tab baru dan cari youtube dan kalau sudah masuk youtube langsung cari nama lagu "isiomo - bleachers" dan klik',
      partialMsg
    ),
    false,
    "New unrelated task after stopped turn must NOT inject <resume_checkpoint>"
  );

  // YouTube fast-path must match Brave + new tab + YouTube + song search + click
  const ytFast = appAutomation.matchDirectDesktopFastPath(
    'oke sekarng buka brave dan buat tab baru dan cari youtube dan kalau sudah masuk youtube langsung cari nama lagu "isiomo - bleachers" dan klik'
  );
  assert.ok(ytFast, "Multi-clause Brave + YouTube song search & click must match fast-path");
  assert.equal(ytFast?.params.action, "search_youtube");
  assert.equal(ytFast?.params.app, "brave");
  assert.equal(ytFast?.params.query, "isiomo - bleachers");
  assert.equal(ytFast?.params.autoplay, true);
});
