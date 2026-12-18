import { describe, expect, it } from "vitest";
import {
  DEFAULT_CDP_PORT,
  isMatchingChatHeader,
  isWhatsAppSubtitleNoise,
  rankFuzzyContactMatches,
} from "@/lib/browser-cdp";

describe("browser-cdp characterization", () => {
  it("exports standard default CDP port", () => {
    expect(DEFAULT_CDP_PORT).toBe(9222);
  });

  it("detects WhatsApp subtitle noise accurately", () => {
    expect(isWhatsAppSubtitleNoise("sedang mengetik...")).toBe(true);
    expect(isWhatsAppSubtitleNoise("juga ada di grup ini")).toBe(true);
    expect(isWhatsAppSubtitleNoise("click here for contact info")).toBe(true);
    expect(isWhatsAppSubtitleNoise("Genta Patra Nugraha")).toBe(false);
  });

  it("verifies WhatsApp chat header matching and blocks wrong group chats", () => {
    expect(isMatchingChatHeader("Genta Patra Nugraha", "Genta")).toBe(true);
    expect(isMatchingChatHeader("Genta", "Genta Patra")).toBe(true);
    expect(isMatchingChatHeader("Naufal", "Naufall")).toBe(true);
    expect(isMatchingChatHeader("YANG ADA ADA AJA", "Genta")).toBe(false);
    expect(isMatchingChatHeader("Nobarrrr", "Naufal")).toBe(false);
  });

  it("ranks direct chats over shared groups, handles typos, and flags ambiguity", () => {
    const directOverGroup = rankFuzzyContactMatches("Genta", [
      { name: "Genta Squad", section: "group" },
      { name: "Genta Patra", section: "chat" },
      { name: "juga ada di grup ini", section: "chat" },
    ]);
    expect(directOverGroup.selected?.name).toBe("Genta Patra");
    expect(directOverGroup.ambiguous).toEqual([]);

    const typoMatch = rankFuzzyContactMatches("gntaa", [
      { name: "Genta", section: "chat" },
      { name: "Budi", section: "chat" },
    ]);
    expect(typoMatch.selected?.name).toBe("Genta");

    const ambiguous = rankFuzzyContactMatches("Andi", [
      { name: "Andi Saputra", section: "chat" },
      { name: "Andi Wijaya", section: "chat" },
    ]);
    expect(ambiguous.selected).toBeNull();
    expect(ambiguous.ambiguous.map((c) => c.name)).toEqual(["Andi Saputra", "Andi Wijaya"]);

    const exactWins = rankFuzzyContactMatches("Andi Saputra", [
      { name: "Andi Saputra", section: "chat" },
      { name: "Andi Saputra Kantor", section: "chat" },
    ]);
    expect(exactWins.selected?.name).toBe("Andi Saputra");
  });
});
