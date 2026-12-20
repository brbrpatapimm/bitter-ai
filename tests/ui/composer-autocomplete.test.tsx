// @vitest-environment jsdom
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import {
  ComposerAutocomplete,
  formatCleanSlashDescription,
  resolveSlashDisplayBadge,
  type SlashCommandItem,
} from "@/components/app/composer-autocomplete";
import { filterSlashCommands } from "@/components/app/chat/chat-helpers";

afterEach(() => {
  cleanup();
});

describe("ComposerAutocomplete Cursor 2-Line layout & 60fps scroll", () => {
  it("renders stacked block-truncated rows, hides repetitive default Bitter AI badge, cleans learned descriptions, and enables paint containment", () => {
    const items: SlashCommandItem[] = [
      {
        id: "skill:ci-security-scanning-with-strix",
        command: "ci-security-scanning-with-strix",
        category: "skill",
        title: "/ci-security-scanning-with-strix",
        description:
          "Add security scanning to CI/CD with Strix — GitHub Actions, GitLab CI, or any pipeline so every pull request gets an automated audit.",
        badge: "Bitter AI",
      },
      {
        id: "skill:learned-coding-lakukan-audit-penuh",
        command: "learned-coding-lakukan-audit-penuh",
        category: "skill",
        title: "/learned-coding-lakukan-audit-penuh",
        description:
          "Auto-distilled verified coding workflow from self-recovered run: Sekarang lakukan AUDIT PENUH",
        badge: "Bitter AI",
      },
      {
        id: "skill:workspace-custom",
        command: "workspace-custom",
        category: "skill",
        title: "/workspace-custom",
        description: "Workspace-local helper",
        badge: "Workspace",
      },
    ];

    render(
      <ComposerAutocomplete
        mode="slash"
        slashItems={items}
        mentionItems={[]}
        activeIndex={0}
        onHoverIndex={vi.fn()}
        onSelectSlash={vi.fn()}
        onSelectMention={vi.fn()}
      />
    );

    const titleEl = screen.getByText("/ci-security-scanning-with-strix");
    const descEl = screen.getByText(/Add security scanning to CI\/CD/i);
    const rowBtn = titleEl.closest("button");
    const listContainer = rowBtn?.parentElement;

    expect(titleEl.className).toContain("block");
    expect(titleEl.className).toContain("truncate");
    expect(descEl.className).toContain("block");
    expect(descEl.className).toContain("truncate");
    expect(rowBtn?.className).toContain("overflow-hidden");
    expect(rowBtn?.className).toContain("[content-visibility:auto]");
    expect(listContainer?.className).toContain("overflow-x-hidden");
    expect(listContainer?.className).toContain("will-change-scroll");

    // Default repetitive "Bitter AI" badge is hidden; distinguishing badges stay visible
    expect(screen.queryByText("Bitter AI")).toBeNull();
    expect(screen.getByText("Learned")).toBeTruthy();
    expect(screen.getByText("Workspace")).toBeTruthy();

    // Learned prefix is simplified cleanly
    expect(screen.getByText("Learned workflow: Sekarang lakukan AUDIT PENUH")).toBeTruthy();
    expect(formatCleanSlashDescription("Auto-distilled verified desktop workflow from self-recovered run: Fix tray")).toBe(
      "Learned workflow: Fix tray"
    );
    expect(resolveSlashDisplayBadge(items[0])).toBeNull();
    expect(resolveSlashDisplayBadge(items[1])).toBe("Learned");
    expect(resolveSlashDisplayBadge(items[2])).toBe("Workspace");

    // Auto-distilled learned-* skills stay out of the / slash popup
    const filtered = filterSlashCommands(items, "");
    expect(filtered.map((i) => i.command)).toEqual([
      "ci-security-scanning-with-strix",
      "workspace-custom",
    ]);
    expect(filterSlashCommands(items, "learned")).toEqual([]);
  });
});
