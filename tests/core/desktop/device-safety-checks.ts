import * as appAutomation from "@/lib/app-automation";
import * as cloudProviders from "@/lib/cloud-providers";
import * as llm from "@/lib/llm";
import * as modelFailover from "@/lib/model-failover";
import * as models from "@/lib/models";
import * as mouseControl from "@/lib/mouse-control";
import * as voiceAudio from "@/lib/voice-audio";
import assert from "node:assert/strict";

export async function checkDeviceSafety() {
  const parsedCmd = mouseControl.parseControlDeviceCommand("/control-device click Chrome");
  assert.equal(parsedCmd.invoked, true);
  assert.equal(parsedCmd.instruction, "click Chrome");

  const parsedEmpty = mouseControl.parseControlDeviceCommand("/control-device");
  assert.equal(parsedEmpty.invoked, true);
  assert.equal(parsedEmpty.instruction, "");

  const parsedNormal = mouseControl.parseControlDeviceCommand("open notepad and click save");
  assert.equal(parsedNormal.invoked, false);

  assert.equal(
    mouseControl.isControlDeviceAuthorized({ message: "/control-device move mouse right" }),
    true
  );
  assert.equal(
    mouseControl.isControlDeviceAuthorized({ message: "move mouse right" }),
    false
  );
  assert.equal(
    mouseControl.isControlDeviceAuthorized({
      message: "yes",
      history: [{ role: "user", content: "/control-device close dialog" }],
    }),
    true
  );
  assert.equal(
    mouseControl.isControlDeviceAuthorized({
      message: "yes",
      history: [{ role: "user", content: "close dialog" }],
    }),
    false
  );

  // OpenClaw circuit breaker: max 3 consecutive identical calls & max 24 actions/turn
  const guard = new mouseControl.ComputerUseActionGuard();
  for (let i = 0;i < 3;i++) {
    assert.equal(guard.checkAndRecord("control_app:mouse_click", { x: 100, y: 200 }).allowed, true);
  }
  const dupBlocked = guard.checkAndRecord("control_app:mouse_click", { x: 100, y: 200 });
  assert.equal(dupBlocked.allowed, false);

  for (let i = 0;i < 21;i++) {
    assert.equal(guard.checkAndRecord("control_app:mouse_move", { x: i * 10, y: 50 }).allowed, true);
  }
  const maxBlocked = guard.checkAndRecord("control_app:mouse_move", { x: 999, y: 50 });
  assert.equal(maxBlocked.allowed, false);

  // Read-only observation calls do not consume mutating-action quota, yet enforce loop & kill-switch
  const roGuard = new mouseControl.ComputerUseActionGuard();
  for (let i = 0;i < 30;i++) {
    const roRes = roGuard.checkAndRecord("inspect_app_ui", { step: i }, { readOnly: true });
    assert.equal(roRes.allowed, true);
    assert.equal(roRes.count, 0);
  }
  for (let i = 0;i < 3;i++) {
    assert.equal(
      roGuard.checkAndRecord("control_app:mouse_position", {}, { readOnly: true }).allowed,
      true
    );
  }
  assert.equal(
    roGuard.checkAndRecord("control_app:mouse_position", {}, { readOnly: true }).allowed,
    false
  );

  const ksGuard = new mouseControl.ComputerUseActionGuard();
  ksGuard.latchKillSwitch("manual_override");
  assert.equal(ksGuard.isHalted().halted, true);
  assert.equal(ksGuard.checkAndRecord("control_app:mouse_move", { x: 10, y: 10 }).allowed, false);
  assert.equal(
    ksGuard.checkAndRecord("control_app:mouse_position", {}, { readOnly: true }).allowed,
    false
  );

  // Coordinates, smooth path, kill-switch & safety gates
  const pt = mouseControl.resolveScreenCoordinate({
    xPct: 50,
    yPct: 50,
    bounds: { left: 100, top: 200, width: 800, height: 600 },
  });
  assert.equal(pt.x, 500);
  assert.equal(pt.y, 500);

  const pathPts = mouseControl.generateSmoothMousePath(
    { x: 0, y: 0 },
    { x: 500, y: 300 },
    12
  );
  assert.ok(pathPts.length === 12);
  assert.equal(pathPts[pathPts.length - 1].x, 500);
  assert.equal(pathPts[pathPts.length - 1].y, 300);

  assert.equal(mouseControl.isInKillSwitchCorner({ x: 2, y: 3 }), true);
  assert.equal(mouseControl.isInKillSwitchCorner({ x: 50, y: 50 }), false);
  assert.equal(
    mouseControl.isManualMouseTakeover({ x: 100, y: 100 }, { x: 145, y: 100 }),
    true
  );

  assert.equal(mouseControl.isBlockedFatalWindow("consent.exe", "User Account Control").blocked, true);
  assert.equal(mouseControl.isBlockedFatalWindow("notepad", "Untitled").blocked, false);

  const uacSafety = appAutomation.evaluateAppControlSafety({
    action: "mouse_move",
    app: "consent.exe",
  });
  assert.equal(uacSafety.hardBlocked, true);

  const fatalSeqSafety = appAutomation.evaluateAppControlSafety({
    action: "mouse_sequence",
    mouseSteps: [{ action: "click", x: 100, y: 100, label: "Delete permanently" }],
  });
  assert.equal(fatalSeqSafety.sensitive, true);

  const fastDesktopChain = models.resolveDesktopFastModelChain(
    [
      { id: "nemotron-3-ultra-550b", name: "Nemotron 550B", available: true, supportsTools: true, executionStatus: "ready" },
      { id: "nemotron-3.5-lightning", name: "Nemotron Lightning", available: true, supportsTools: true, executionStatus: "ready" },
      { id: "openrouter/free", name: "Free Router", available: true, supportsTools: true, executionStatus: "slot" },
    ],
    ["nemotron-3-ultra-550b", "openrouter/free", "auto:fast"]
  );
  assert.ok(fastDesktopChain.indexOf("nemotron-3.5-lightning") === 0);
  assert.ok(
    fastDesktopChain.indexOf("nemotron-3.5-lightning") <
    fastDesktopChain.indexOf("nemotron-3-ultra-550b")
  );
  assert.equal(fastDesktopChain.includes("openrouter/free"), false);
  assert.equal(fastDesktopChain.includes("auto:fast"), false);

  assert.equal(modelFailover.HEDGE_DELAY_DESKTOP_MS, 3000);
  assert.equal(modelFailover.getFirstTokenTimeoutMs(0, false, true), 6500);
  assert.equal(modelFailover.getFirstTokenTimeoutMs(1, false, true), 5000);

  llm.markModelTemporarilyUnavailable("nemotron-3.5-lightning", 90_000);
  assert.equal(llm.isModelOnCooldown("nemotron-3.5-lightning"), true);
  llm.clearModelCooldown("nemotron-3.5-lightning");
  assert.equal(llm.isModelOnCooldown("nemotron-3.5-lightning"), false);

  assert.equal(
    mouseControl.looksLikePrematureManualTutorial(
      "Search bar at top center (x_pct=50%, y_pct=7%).\n\nSteps:\n- Click search bar -> type The Froge"
    ),
    true
  );
  assert.equal(
    mouseControl.looksLikePrematureManualTutorial(
      "Selesai. Game The Froge sudah dibuka di Roblox."
    ),
    false
  );

  const hotkeySeqSafety = appAutomation.evaluateAppControlSafety({
    action: "mouse_sequence",
    mouseSteps: [{ action: "press_key", keys: "alt+f4" }],
  });
  assert.equal(hotkeySeqSafety.sensitive, true);

  assert.equal(
    mouseControl.isControlDeviceAuthorized({
      message: "langsung play",
      history: [
        { role: "user", content: "/control-device buka youtube music" },
        { role: "assistant", content: "YouTube Music sudah dibuka." },
      ],
    }),
    true
  );
  assert.equal(
    mouseControl.isControlDeviceAuthorized({
      message: "stop",
      history: [
        { role: "user", content: "/control-device buka youtube music" },
        { role: "assistant", content: "YouTube Music sudah dibuka." },
      ],
    }),
    false
  );
  assert.equal(
    mouseControl.isControlDeviceAuthorized({
      message: "langsung play",
      history: [
        { role: "user", content: "/control-device buka youtube music" },
        { role: "assistant", content: "YouTube Music sudah dibuka." },
        { role: "user", content: "stop" },
        { role: "assistant", content: "Mode control-device dihentikan." },
      ],
    }),
    false
  );
  assert.equal(
    mouseControl.isControlDeviceAuthorized({
      message: "langsung play",
      history: [
        { role: "user", content: "halo, bantu cek kode ini" },
        { role: "assistant", content: "Baik." },
      ],
    }),
    false
  );

  assert.equal(
    appAutomation.matchDirectDesktopFastPath(
      "cari nama lagu laufey dan cari playlist paling rame"
    ),
    null
  );
  const fastPlay = appAutomation.matchDirectDesktopFastPath("langsung play");
  assert.ok(fastPlay, "Expected 'langsung play' to match fast-path");
  assert.equal(fastPlay?.params.action, "media");
  assert.equal(fastPlay?.params.mediaAction, "play");

  const fastWa = appAutomation.matchDirectDesktopFastPath(
    "cari nama kontak Genta Patra Nugraha dan kamu kirim pesan BitterAI 10x"
  );
  assert.ok(fastWa, "Expected WhatsApp contact+repeat command to match fast-path");
  assert.equal(fastWa?.params.action, "whatsapp_send");
  assert.equal(fastWa?.params.contact, "Genta Patra Nugraha");
  assert.equal(fastWa?.params.messages?.length, 10);
  assert.equal(fastWa?.params.messages?.[0], "BitterAI");

  assert.equal(
    voiceAudio.stripMarkdownForSpeech("**Done**: see `lib/test.ts` [docs](https://example.com)"),
    "Done: see lib/test.ts docs"
  );
  assert.equal(voiceAudio.detectSpeechLang("Saya sudah membuka aplikasi itu."), "id-ID");
  assert.equal(voiceAudio.detectSpeechLang("Task completed successfully."), "en-US");
  assert.equal(voiceAudio.detectSpeechLang("完了しました"), "ja-JP");

  const wavBlob = voiceAudio.encodePcmToWav(new Float32Array([0, 0.5, -0.5, 0.25]), 16000);
  assert.equal(wavBlob.size, 44 + 4 * 2);
  const wavBytes = new Uint8Array(await wavBlob.arrayBuffer());
  assert.equal(String.fromCharCode(...wavBytes.slice(0, 4)), "RIFF");
  assert.equal(String.fromCharCode(...wavBytes.slice(8, 12)), "WAVE");

  // Custom OpenAI + Anthropic providers & auto-pool balance safety
  assert.equal(
    cloudProviders.normalizeCustomBaseUrl("https://api.sakelar.ai/v1/chat/completions/", "openai"),
    "https://api.sakelar.ai/v1"
  );
  assert.equal(
    cloudProviders.normalizeCustomBaseUrl("https://api.sakelar.ai/v1/messages/", "anthropic"),
    "https://api.sakelar.ai"
  );
  assert.equal(
    cloudProviders.resolveAnthropicApiUrl("https://api.sakelar.ai", "/messages"),
    "https://api.sakelar.ai/v1/messages"
  );
  assert.equal(
    cloudProviders.resolveAnthropicApiUrl("https://api.sakelar.ai/v1", "/messages"),
    "https://api.sakelar.ai/v1/messages"
  );
}
