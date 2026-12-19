import { test } from "vitest";
import assert from "node:assert/strict";

test("root-cause-desktop-routing-and-acp-sanitizer: blocks research/contact false positives & eliminates native-JSON contradictions", async () => {
  const aa = (await import(
    "@/lib/app-automation"
  )) as typeof import("@/lib/app-automation");
  const cliCompat = (await import(
    "@/lib/cli-provider-compat"
  )) as typeof import("@/lib/cli-provider-compat");

  // 1) Research / contact-info / skip follow-ups must NEVER hijack into Windows Desktop Control mode
  assert.equal(
    aa.isPureDesktopControlTurn("apakah kmau menemukan data nya? whatsapp,no telp,email atau apapun"),
    false,
    "Asking for someone's WhatsApp/phone/email contact info must NOT trigger Desktop Control mode"
  );
  assert.equal(
    aa.isPureDesktopControlTurn(
      'saya cuman menebak nama asli nya ""Zhillan Zhalila" lahir antara 2005 dan 2006',
      "Coba cari di browser atau cek akun Instagram/TikTok/WhatsApp miliknya."
    ),
    false,
    "Short research follow-up must NOT inherit Desktop Control mode from platform words in prose"
  );
  assert.equal(
    aa.isPureDesktopControlTurn("oke langsung skip nama orang"),
    false,
    "'skip nama orang' must NOT match media 'skip' desktop control"
  );
  assert.equal(
    aa.isPureDesktopControlTurn("apakah anda sudah nge cek nya sampai ke media sosial nya?"),
    false
  );

  // 2) Legitimate desktop commands and real desktop-tool follow-ups MUST still trigger Desktop Control mode
  assert.equal(aa.isPureDesktopControlTurn("tutup discord"), true);
  assert.equal(aa.isPureDesktopControlTurn("buka brave cari lagu tulus di youtube"), true);
  assert.equal(aa.isPureDesktopControlTurn("kirim pesan halo ke budi di whatsapp"), true);
  assert.equal(
    aa.isPureDesktopControlTurn("Genta Patra Nugraha", "", false, {
      previousTurnUsedDesktopTools: true,
    }),
    true,
    "Disambiguation reply after a real desktop tool call must continue desktop control"
  );

  // 3) ACP bridge sanitizer must leave ZERO 'native JSON' or 'without <tool_call>' contradictions
  const desktopPrompt =
    "Active desktop & CLI tools (execute IMMEDIATELY via native JSON tool calls, zero permission needed):\n1. Invoke native JSON tools directly without preamble or <tool_call>/<think> tags.\n2. Call declared tools via native JSON only — no preamble, self-talk, or raw `<tool_call>`/`<think>` text.";
  const sanitized = cliCompat.sanitizeAcpBridgePromptText(desktopPrompt);
  assert.ok(!/native\s+JSON/i.test(sanitized), `Sanitized ACP prompt must contain zero 'native JSON': ${sanitized}`);
  assert.ok(
    !/without\s+(?:preamble\s+or\s+)?`?<tool_call>`?/i.test(sanitized),
    `Sanitized ACP prompt must never forbid <tool_call>: ${sanitized}`
  );
  assert.ok(sanitized.includes("<tool_call>"), "Sanitized ACP prompt must direct Bitter AI XML <tool_call> blocks");
});
