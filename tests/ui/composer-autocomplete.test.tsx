// @vitest-environment jsdom
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import {
  ComposerAutocomplete,
  type SlashCommandItem,
} from "@/components/app/composer-autocomplete";

afterEach(() => {
  cleanup();
});

describe("ComposerAutocomplete slash command truncation and overflow", () => {
  it("renders long slash titles and descriptions as block-truncated text inside a constrained flex container without horizontal overflow", () => {
    Element.prototype.scrollIntoView = vi.fn();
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
    const badgeEl = screen.getByText("Bitter AI");
    const rowBtn = titleEl.closest("button");
    const listContainer = rowBtn?.parentElement;

    expect(titleEl.className).toContain("block");
    expect(titleEl.className).toContain("truncate");
    expect(descEl.className).toContain("block");
    expect(descEl.className).toContain("truncate");
    expect(badgeEl.className).toContain("shrink-0");
    expect(rowBtn?.className).toContain("overflow-hidden");
    expect(listContainer?.className).toContain("overflow-x-hidden");
  });
});
