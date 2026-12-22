"use client";

import * as React from "react";
import { Check, RefreshCw, RotateCcw, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useActionsInbox } from "./use-actions-inbox";

export type {
  HubActionProposal,
  HubActionReceipt,
  HubInboxSuggestion,
} from "./use-actions-inbox";

export function AgentHubActionsInbox({
  workspaceRoot,
  defaultArgsByProposalId,
}: {
  workspaceRoot: string | null;
  defaultArgsByProposalId?: Record<string, string>;
}) {
  const s = useActionsInbox(workspaceRoot, defaultArgsByProposalId);

  if (!workspaceRoot) {
    return (
      <div className="rounded-xl border border-dashed border-border/70 bg-card/30 px-4 py-8 text-center text-xs text-muted-foreground">
        Link a local workspace folder to review actions and proactive inbox items.
      </div>
    );
  }

  return (
    <div
      role="region"
      aria-label="Action review and proactive inbox"
      className="flex flex-col gap-4"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">Actions &amp; Inbox</span>
          {s.isOffline && (
            <span className="rounded border border-[#cf8a92]/35 bg-[#cf8a92]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#cf8a92]">
              offline
            </span>
          )}
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={s.loading}
          onClick={() => void s.refresh(false)}
          aria-label="Refresh actions and inbox"
          className="h-7 gap-1.5 text-xs"
        >
          <RefreshCw className={cn("size-3", s.loading && "animate-spin")} />
          Refresh
        </Button>
      </div>

      {s.errorBanner && (
        <div
          role="alert"
          className="rounded-lg border border-[#cf8a92]/40 bg-[#cf8a92]/10 px-3 py-2 text-xs text-[#cf8a92]"
        >
          {s.errorBanner}
        </div>
      )}

      {s.statusMessage && (
        <div
          role="status"
          className="rounded-lg border border-[#8ab89d]/35 bg-[#8ab89d]/10 px-3 py-2 text-xs text-[#8ab89d]"
        >
          {s.statusMessage}
        </div>
      )}

      <section aria-label="Action proposals" className="space-y-2">
        <h3 className="text-xs font-medium text-muted-foreground">
          Proposals ({s.proposals.length})
        </h3>
        {s.proposals.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border/60 px-3 py-4 text-xs text-muted-foreground">
            No action proposals.
          </p>
        ) : (
          s.proposals.map((p) => {
            const busy = s.busyIds.has(p.proposalId);
            const appliedReceipt = s.receipts.find(
              (r) => r.proposalId === p.proposalId && r.effectStatus === "applied"
            );
            return (
              <article
                key={p.proposalId}
                data-proposal-id={p.proposalId}
                className="flex flex-col gap-2 rounded-lg border border-border bg-card/70 p-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <span className="font-medium text-foreground">
                      {p.tool}: {p.normalizedTarget || "(no target)"}
                    </span>
                    <span className="ml-2 font-mono text-[10px] text-muted-foreground">
                      {p.finalDecision}
                    </span>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || p.finalDecision === "deny" || Boolean(appliedReceipt)}
                    onClick={() => void s.handleApproveAndExecute(p)}
                    aria-label={`Approve ${p.normalizedTarget || p.proposalId}`}
                    className="h-7 gap-1 text-xs"
                  >
                    <Check className="size-3" />
                    Approve
                  </Button>
                </div>
                <p className="text-[11px] text-muted-foreground">{p.impactSummary}</p>
                {p.finalDecision === "ask" && !appliedReceipt && (
                  <textarea
                    aria-label={`Arguments JSON for ${p.proposalId}`}
                    value={s.argsDrafts[p.proposalId] ?? ""}
                    onChange={(e) =>
                      s.setArgsDrafts((prev) => ({ ...prev, [p.proposalId]: e.target.value }))
                    }
                    placeholder='{"path":"src/parser.ts","target":"...","replacement":"..."}'
                    rows={2}
                    className="w-full rounded-md border border-border bg-background px-2 py-1 font-mono text-[10.5px] text-foreground"
                  />
                )}
              </article>
            );
          })
        )}
      </section>

      <section aria-label="Action receipts" className="space-y-2">
        <h3 className="text-xs font-medium text-muted-foreground">
          Receipts ({s.receipts.length})
        </h3>
        {s.receipts.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border/60 px-3 py-4 text-xs text-muted-foreground">
            No receipts yet.
          </p>
        ) : (
          s.receipts.map((r) => {
            const busy = s.busyIds.has(r.receiptId);
            const isUndone = Boolean(r.undoneAt);
            return (
              <article
                key={r.receiptId}
                data-receipt-id={r.receiptId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card/70 p-3 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="font-mono text-[11px] text-foreground">
                    {r.receiptId} · {isUndone ? "undone" : r.effectStatus || r.status}
                  </div>
                  <div className="text-[11px] text-muted-foreground">{r.resultSummary}</div>
                </div>
                {r.checkpointId && !isUndone && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void s.handleUndo(r)}
                    aria-label={`Undo ${r.receiptId}`}
                    className="h-7 gap-1 text-xs"
                  >
                    <RotateCcw className="size-3" />
                    Undo
                  </Button>
                )}
              </article>
            );
          })
        )}
      </section>

      <section aria-label="Proactive inbox suggestions" className="space-y-2">
        <h3 className="text-xs font-medium text-muted-foreground">
          Inbox Suggestions ({s.suggestions.length})
        </h3>
        {s.suggestions.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border/60 px-3 py-4 text-xs text-muted-foreground">
            Inbox is clear.
          </p>
        ) : (
          s.suggestions.map((item) => {
            const busy = s.busyIds.has(item.suggestionId);
            return (
              <article
                key={item.suggestionId}
                data-suggestion-id={item.suggestionId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card/70 p-3 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="font-medium text-foreground">
                    {item.proposedAction}
                    <span className="ml-2 font-mono text-[10px] text-muted-foreground">
                      {item.state}
                    </span>
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {item.targetRef} · {item.evidenceSummary}
                  </div>
                  {item.enqueuedJobId && (
                    <div className="font-mono text-[10.5px] text-[#8ab89d]">
                      job: {item.enqueuedJobId}
                    </div>
                  )}
                  {item.dispatchError && (
                    <div className="font-mono text-[10.5px] text-[#cf8a92]">
                      {item.dispatchError}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || item.state === "dismissed" || item.state === "stale_closed"}
                    onClick={() => void s.handleAcceptSuggestion(item)}
                    aria-label={`Accept ${item.proposedAction}`}
                    className="h-7 gap-1 text-xs"
                  >
                    <Check className="size-3" />
                    Accept
                  </Button>
                  {item.state === "active" && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void s.handleDismissSuggestion(item)}
                      aria-label={`Dismiss ${item.proposedAction}`}
                      className="h-7 px-2 text-xs text-muted-foreground"
                    >
                      <X className="size-3" />
                    </Button>
                  )}
                </div>
              </article>
            );
          })
        )}
      </section>
    </div>
  );
}
