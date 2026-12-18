import { describe, expect, it } from "vitest";
import {
  NON_DESKTOP_RESEARCH_OR_INFO_RE,
  evaluateAppControlSafety,
  expandSequentialMessages,
  isPureDesktopControlTurn,
  matchDirectDesktopFastPath,
} from "@/lib/app-automation";

describe("app-automation characterization", () => {
  it("enforces safety confirmation and hard-blocks fatal OS windows", () => {
    expect(
      evaluateAppControlSafety({ action: "window", app: "code", windowAction: "close" }).sensitive
    ).toBe(true);

    expect(
      evaluateAppControlSafety({ action: "press_key", keys: "alt+f4" }).sensitive
    ).toBe(true);

    expect(
      evaluateAppControlSafety({ action: "click_element", elementName: "Confirm Payment" }).sensitive
    ).toBe(true);

    expect(
      evaluateAppControlSafety({ action: "eval_js", script: "document.forms[0].submit()" }).sensitive
    ).toBe(true);

    expect(
      evaluateAppControlSafety({ action: "launch", target: "regedit" }).sensitive
    ).toBe(true);

    const fatal = evaluateAppControlSafety({ action: "mouse_click", app: "consent" });
    expect(fatal.sensitive).toBe(true);
    expect(fatal.hardBlocked).toBe(true);

    expect(
      evaluateAppControlSafety({ action: "media", app: "brave", mediaAction: "play" }).sensitive
    ).toBe(false);
  });

  it("classifies pure desktop turns while never hijacking coding or people-research prompts", () => {
    expect(isPureDesktopControlTurn("buka spotify")).toBe(true);
    expect(isPureDesktopControlTurn("pause lagu di brave")).toBe(true);
    expect(isPureDesktopControlTurn("kirim chat ke Genta : halo")).toBe(true);

    // Must never hijack coding or research
    expect(isPureDesktopControlTurn("fix bug typescript di app/api/chat/route.ts")).toBe(false);
    expect(isPureDesktopControlTurn("cari data seseorang whatsapp dan emailnya")).toBe(false);
    expect(NON_DESKTOP_RESEARCH_OR_INFO_RE.test("cari biodata dan no telp dia")).toBe(true);
    expect(isPureDesktopControlTurn("buka spotify", "", true)).toBe(false);
  });

  it("expands sequential and repeated message shorthands", () => {
    expect(expandSequentialMessages("Test_1 sampai Test_4")).toEqual([
      "Test_1",
      "Test_2",
      "Test_3",
      "Test_4",
    ]);
    expect(expandSequentialMessages("Halo 3x")).toEqual(["Halo", "Halo", "Halo"]);
    expect(expandSequentialMessages("Halo biasa")).toBeNull();
  });

  it("matches direct desktop fast-path intents accurately", () => {
    const play = matchDirectDesktopFastPath("play lagu di spotify");
    expect(play?.params).toMatchObject({ app: "spotify", action: "media", mediaAction: "play" });

    const launch = matchDirectDesktopFastPath("buka kalkulator");
    expect(launch?.params).toMatchObject({ action: "launch", target: "calc" });

    const yt = matchDirectDesktopFastPath("cari lagu lofi hip hop di youtube dan play");
    expect(yt?.params).toMatchObject({
      action: "search_youtube",
      query: "lofi hip hop",
      autoplay: true,
    });

    const wa = matchDirectDesktopFastPath('kirim pesan "Test_1 sampai Test_3" ke Genta');
    expect(wa?.params).toMatchObject({
      action: "whatsapp_send",
      contact: "Genta",
      messages: ["Test_1", "Test_2", "Test_3"],
    });

    const openUrl = matchDirectDesktopFastPath("buka tab baru https://example.com di chrome");
    expect(openUrl?.params).toMatchObject({
      app: "chrome",
      action: "navigate_url",
      url: "https://example.com",
      openNewTab: true,
    });

    // Complex coding prompt never matches fast-path
    expect(matchDirectDesktopFastPath("buka file src/app.ts dan refactor")).toBeNull();
  });
});
