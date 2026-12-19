import { describe, expect, it } from "vitest";
import {
  countDiffStats,
  encodeSpacesInFileLinks,
  filterSlashCommands,
  formatBytes,
  parseAskQuotedUserMessage,
} from "@/components/app/chat/chat-helpers";
import type { SlashCommandItem } from "@/components/app/composer-autocomplete";

describe("chat presentation helpers", () => {
  it("separates the leading quote from the question with Windows line endings", () => {
    expect(parseAskQuotedUserMessage("  > First line\r\n> Second line\r\n\r\nExplain this.")).toEqual({
      quote: "First line\nSecond line",
      body: "Explain this.",
    });
  });

  it("leaves an ordinary message containing a later block quote intact", () => {
    expect(parseAskQuotedUserMessage("Explain the example.\n> Example text")).toBeNull();
    expect(parseAskQuotedUserMessage(">  ")).toBeNull();
  });

  it("encodes spaces in file links while preserving other markdown", () => {
    const input = "[Local file](file:///C:/My Workspace/notes.md) and [Website](https://example.com/a%20b)";
    expect(encodeSpacesInFileLinks(input))
      .toBe("[Local file](file:///C:/My%20Workspace/notes.md) and [Website](https://example.com/a%20b)");
  });

  it("counts all changed lines while capping the diff preview", () => {
    const proposed = Array.from({ length: 20 }, (_, index) => `added ${index + 1}\n`).join("");
    const stats = countDiffStats("previous line\n", proposed);
    expect(stats).toMatchObject({ added: 20, removed: 1 });
    expect(stats.previewLines).toHaveLength(14);
    expect(stats.previewLines[0]).toEqual({ type: "del", text: "previous line" });
    expect(stats.previewLines[13]).toEqual({ type: "add", text: "added 13" });
  });

  it("formats attachment sizes at the unit boundaries", () => {
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(1024 * 1024)).toBe("1.0 MB");
  });

  it("filters slash suggestions by command or description and limits the results to 24", () => {
    const makeCommand = (command: string, description: string): SlashCommandItem => ({
      id: command,
      command,
      title: `/${command}`,
      description,
      category: "built-in",
    });
    const items = [
      makeCommand("Search", "Find files"),
      makeCommand("lookup", "Search text"),
      ...Array.from({ length: 25 }, (_, index) => makeCommand(`item-${index}`, "Unrelated")),
    ];
    expect(filterSlashCommands(items, "search")).toEqual(items.slice(0, 2));
    expect(filterSlashCommands(items, "")).toEqual(items.slice(0, 24));
  });
});
