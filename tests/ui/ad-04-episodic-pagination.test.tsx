// @vitest-environment jsdom
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { EpisodicMemoryItem } from "@/components/app/settings/settings-types";
import { EpisodicMemorySection } from "@/components/app/settings/episodic-memory-section";
import {
  mergeUniqueEpisodicItems,
  useEpisodicMemoryControls,
} from "@/components/app/settings/use-episodic-memory-controls";

function makeItem(id: number, scope = "ws:alpha"): EpisodicMemoryItem {
  return {
    id,
    scope,
    category: "fact",
    memoryKind: "fact",
    sourceKind: "user_confirmed",
    title: `Fact ${id}`,
    content: `Body for item ${id}`,
    confirmedAt: 1_700_000_000_000,
    expiresAt: null,
    filePath: null,
    recallReason: "Matched current workspace.",
  };
}

describe("Card 04 episodic memory pagination UI & hook", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    cleanup();
  });

  it("renders Load more, loading state, and Retry on error cleanly", () => {
    const onLoadMore = vi.fn(async () => {});
    const { rerender } = render(
      <EpisodicMemorySection
        activeWorkspace={{ id: "ws-a", name: "Workspace A" }}
        scopeType="workspace"
        items={[makeItem(1), makeItem(2)]}
        totalCount={101}
        hasMore={true}
        loadingMore={false}
        loadError={null}
        saving={false}
        onChangeScopeType={vi.fn()}
        onLoadMore={onLoadMore}
        onAdd={vi.fn(async () => true)}
        onCorrect={vi.fn(async () => true)}
        onDelete={vi.fn(async () => true)}
        onExport={vi.fn(async () => {})}
        onWipeWorkspace={vi.fn(async () => true)}
      />
    );

    const loadMoreBtn = screen.getByRole("button", { name: "Load more" });
    fireEvent.click(loadMoreBtn);
    expect(onLoadMore).toHaveBeenCalledWith("workspace");

    rerender(
      <EpisodicMemorySection
        activeWorkspace={{ id: "ws-a", name: "Workspace A" }}
        scopeType="workspace"
        items={[makeItem(1), makeItem(2)]}
        totalCount={101}
        hasMore={true}
        loadingMore={false}
        loadError="Network timeout"
        saving={false}
        onChangeScopeType={vi.fn()}
        onLoadMore={onLoadMore}
        onAdd={vi.fn(async () => true)}
        onCorrect={vi.fn(async () => true)}
        onDelete={vi.fn(async () => true)}
        onExport={vi.fn(async () => {})}
        onWipeWorkspace={vi.fn(async () => true)}
      />
    );

    expect(screen.getByText("Network timeout")).toBeTruthy();
    const retryBtn = screen.getByRole("button", { name: "Retry" });
    fireEvent.click(retryBtn);
    expect(onLoadMore).toHaveBeenCalledTimes(2);
  });

  it("deduplicates overlapping pages by id and ignores late responses from a previous workspace", async () => {
    expect(mergeUniqueEpisodicItems([makeItem(1), makeItem(2)], [makeItem(2), makeItem(3)]).map((i) => i.id)).toEqual([
      1, 2, 3,
    ]);

    let resolveStale!: (value: Response) => void;
    const stalePromise = new Promise<Response>((resolve) => {
      resolveStale = resolve;
    });

    const fetchMock = vi.fn().mockImplementationOnce(() => stalePromise);
    global.fetch = fetchMock as unknown as typeof fetch;

    const { result, rerender } = renderHook(
      ({ ws }: { ws: { id: string; name: string } }) => useEpisodicMemoryControls(ws),
      { initialProps: { ws: { id: "ws-a", name: "Workspace A" } } }
    );

    act(() => {
      result.current.hydrateFromMemoryResponse({
        episodicMemories: [makeItem(1, "ws:a"), makeItem(2, "ws:a")],
        episodicTotalCount: 3,
        episodicHasMore: true,
        episodicNextOffset: 2,
        globalEpisodicMemories: [makeItem(99, "global")],
        globalEpisodicTotalCount: 1,
        globalEpisodicHasMore: false,
      });
    });

    // Start Load More on ws-a (slow response)
    let loadPromise!: Promise<void>;
    act(() => {
      loadPromise = result.current.handleLoadMore("workspace");
    });

    // Switch workspace to ws-b before ws-a response arrives
    rerender({ ws: { id: "ws-b", name: "Workspace B" } });
    act(() => {
      result.current.hydrateFromMemoryResponse({
        episodicMemories: [makeItem(50, "ws:b")],
        episodicTotalCount: 1,
        episodicHasMore: false,
      });
    });

    // Now the stale ws-a page arrives late -> must be completely ignored!
    await act(async () => {
      resolveStale(
        new Response(
          JSON.stringify({
            ok: true,
            items: [makeItem(3, "ws:a")],
            totalCount: 3,
            hasMore: false,
            nextOffset: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );
      await loadPromise;
    });

    await waitFor(() => {
      expect(result.current.items.map((i) => i.id)).toEqual([50]);
      expect(result.current.totalCount).toBe(1);
    });

    // Global state stays isolated from workspace switch
    act(() => {
      result.current.setScopeType("global");
    });
    expect(result.current.items.map((i) => i.id)).toEqual([99]);
  });
});
