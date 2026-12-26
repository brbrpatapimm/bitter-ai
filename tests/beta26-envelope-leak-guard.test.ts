import { describe, expect, it } from "vitest";
import {
  StreamSanitizer,
  sanitizeHistoryAssistantText,
  stripMetaSelfTalk,
} from "@/lib/stream-guard/sanitizer";

describe("beta.26 leaked prompt envelope tag sanitizer", () => {
  const leakedSample = [
    "Saya cek dulu skill ui-ux-pro-max sebelum merancang referensi UI/UX.",
    "",
    "</USER_REQUEST> <ADDITIONAL_METADATA> The current local time is: 2026-12-26T20:21:20+07:00. </ADDITIONAL_METADATA>",
    "</USER_REQUEST> <ADDITIONAL_METADATA> The current local time is: 2026-12-26T20:21:30+07:00. </ADDITIONAL_METADATA>",
    "</USER_REQUEST> <ADDITIONAL_METADATA> The current local time is: 2026-12-26T20:21:44+07:00. </ADDITIONAL_METADATA>",
    "",
    "Berikut 5 referensi UI/UX monokromnya.",
  ].join("\n");

  it("strips leaked </USER_REQUEST> and <ADDITIONAL_METADATA> blocks during chunked streaming", () => {
    const sanitizer = new StreamSanitizer();
    let streamed = "";
    // Feed in awkward small chunks that split tags mid-token!
    for (let i = 0; i < leakedSample.length; i += 7) {
      streamed += sanitizer.push(leakedSample.slice(i, i + 7));
    }
    streamed += sanitizer.flush();

    expect(streamed).not.toContain("USER_REQUEST");
    expect(streamed).not.toContain("ADDITIONAL_METADATA");
    expect(streamed).not.toContain("2026-12-26T20:21:");
    expect(streamed).toContain("Saya cek dulu skill ui-ux-pro-max");
    expect(streamed).toContain("Berikut 5 referensi UI/UX monokromnya.");
  });

  it("strips leaked prompt envelope tags in sanitizeHistoryAssistantText and stripMetaSelfTalk", () => {
    const hist = sanitizeHistoryAssistantText(leakedSample);
    expect(hist).not.toContain("USER_REQUEST");
    expect(hist).not.toContain("ADDITIONAL_METADATA");
    expect(hist).toContain("Berikut 5 referensi UI/UX monokromnya.");

    const final = stripMetaSelfTalk(
      `${leakedSample}\n<SYSTEM_MESSAGE>internal heartbeat</SYSTEM_MESSAGE>\n<EPHEMERAL_MESSAGE>hidden note</EPHEMERAL_MESSAGE>`
    );
    expect(final).not.toContain("USER_REQUEST");
    expect(final).not.toContain("ADDITIONAL_METADATA");
    expect(final).not.toContain("SYSTEM_MESSAGE");
    expect(final).not.toContain("EPHEMERAL_MESSAGE");
    expect(final).not.toContain("internal heartbeat");
    expect(final).not.toContain("hidden note");
  });

  it("preserves normal HTML/code blocks and user-facing <content> markup", () => {
    const sanitizer = new StreamSanitizer();
    const okText = "```html\n<section><content>Hello Card</content></section>\n```";
    const out = sanitizer.push(okText) + sanitizer.flush();
    expect(out).toBe(okText);
  });
});
