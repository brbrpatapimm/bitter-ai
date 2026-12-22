"use client";

import * as React from "react";

export interface HubActionProposal {
  proposalId: string;
  tool: string;
  capability: string;
  normalizedTarget: string | null;
  targetSha: string;
  impactSummary: string;
  finalDecision: "allow" | "ask" | "deny";
  reasonDetail: string;
  baseFileHash?: string | null;
}

export interface HubActionReceipt {
  receiptId: string;
  proposalId: string;
  tool: string;
  normalizedTarget: string | null;
  status: string;
  effectStatus?: string;
  beforeHash?: string | null;
  afterHash?: string | null;
  checkpointId?: string | null;
  undoneAt?: number | null;
  afterUndoHash?: string | null;
  resultSummary: string;
}

export interface HubInboxSuggestion {
  suggestionId: string;
  reasonCode: string;
  targetRef: string;
  activeSha: string;
  proposedAction: string;
  evidenceSummary: string;
  state: string;
  enqueuedJobId?: string | null;
  dispatchError?: string | null;
}

const SYNC_CHANNEL_NAME = "bitter-workforce-sync";
const SYNC_STORAGE_KEY = "bitter_workforce_sync_tick";

function broadcastWorkforceSync(workspaceRoot: string) {
  const payload = { workspaceRoot, ts: Date.now() };
  try {
    if (typeof BroadcastChannel !== "undefined") {
      const ch = new BroadcastChannel(SYNC_CHANNEL_NAME);
      ch.postMessage(payload);
      ch.close();
    }
  } catch {
    // Fall back to storage event below
  }
  try {
    window.localStorage.setItem(SYNC_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota issues
  }
}

export function useActionsInbox(
  workspaceRoot: string | null,
  defaultArgsByProposalId?: Record<string, string>
) {
  const [proposals, setProposals] = React.useState<HubActionProposal[]>([]);
  const [receipts, setReceipts] = React.useState<HubActionReceipt[]>([]);
  const [suggestions, setSuggestions] = React.useState<HubInboxSuggestion[]>([]);
  const [argsDrafts, setArgsDrafts] = React.useState<Record<string, string>>(
    defaultArgsByProposalId ?? {}
  );
  const [busyIds, setBusyIds] = React.useState<Set<string>>(() => new Set());
  const [loading, setLoading] = React.useState(false);
  const [errorBanner, setErrorBanner] = React.useState<string | null>(null);
  const [statusMessage, setStatusMessage] = React.useState<string | null>(null);
  const [isOffline, setIsOffline] = React.useState(false);
  const fetchSeqRef = React.useRef(0);

  const setBusy = React.useCallback((id: string, busy: boolean) => {
    setBusyIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const refresh = React.useCallback(
    async (silent = false) => {
      if (!workspaceRoot) return;
      const mySeq = ++fetchSeqRef.current;
      if (!silent) setLoading(true);
      try {
        const qs = `workspaceRoot=${encodeURIComponent(workspaceRoot)}`;
        const [reviewRes, inboxRes] = await Promise.all([
          fetch(`/api/workforce/action-review?${qs}`),
          fetch(`/api/workforce/inbox?${qs}&includeClosed=1`),
        ]);
        if (mySeq !== fetchSeqRef.current) return;
        if (!reviewRes.ok || !inboxRes.ok) {
          const errBody = (await (reviewRes.ok ? inboxRes : reviewRes)
            .json()
            .catch(() => null)) as { error?: string } | null;
          setErrorBanner(errBody?.error || "Failed to load action review and inbox state.");
          return;
        }
        const reviewData = (await reviewRes.json()) as {
          proposals?: HubActionProposal[];
          receipts?: HubActionReceipt[];
        };
        const inboxData = (await inboxRes.json()) as {
          suggestions?: HubInboxSuggestion[];
        };
        setProposals(reviewData.proposals ?? []);
        setReceipts(reviewData.receipts ?? []);
        setSuggestions(inboxData.suggestions ?? []);
        setIsOffline(false);
      } catch {
        if (mySeq === fetchSeqRef.current) {
          setIsOffline(true);
          setErrorBanner("Disconnected from local runtime. Waiting to reconnect.");
        }
      } finally {
        if (!silent && mySeq === fetchSeqRef.current) setLoading(false);
      }
    },
    [workspaceRoot]
  );

  React.useEffect(() => {
    void refresh(false);
  }, [refresh]);

  React.useEffect(() => {
    if (!workspaceRoot) return;
    let channel: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== "undefined") {
        channel = new BroadcastChannel(SYNC_CHANNEL_NAME);
        channel.onmessage = (ev: MessageEvent<{ workspaceRoot?: string }>) => {
          if (!ev.data?.workspaceRoot || ev.data.workspaceRoot === workspaceRoot) {
            void refresh(true);
          }
        };
      }
    } catch {
      channel = null;
    }
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === SYNC_STORAGE_KEY && ev.newValue) {
        try {
          const parsed = JSON.parse(ev.newValue) as { workspaceRoot?: string };
          if (!parsed.workspaceRoot || parsed.workspaceRoot === workspaceRoot) {
            void refresh(true);
          }
        } catch {
          void refresh(true);
        }
      }
    };
    const onOnline = () => {
      setIsOffline(false);
      setErrorBanner(null);
      void refresh(true);
    };
    const onOffline = () => {
      setIsOffline(true);
      setErrorBanner("Offline — reconnect to inspect committed jobs and receipts.");
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      channel?.close();
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [workspaceRoot, refresh]);

  const handleApproveAndExecute = async (proposal: HubActionProposal) => {
    if (!workspaceRoot) return;
    setBusy(proposal.proposalId, true);
    setErrorBanner(null);
    setStatusMessage(null);
    try {
      let liveArgs: Record<string, unknown> = {};
      const draftRaw = argsDrafts[proposal.proposalId]?.trim();
      if (draftRaw) {
        try {
          liveArgs = JSON.parse(draftRaw) as Record<string, unknown>;
        } catch {
          setErrorBanner("Invalid JSON arguments for proposal.");
          return;
        }
      } else if (proposal.normalizedTarget) {
        liveArgs = { path: proposal.normalizedTarget };
      }

      const approveRes = await fetch("/api/workforce/action-review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve", workspaceRoot, proposalId: proposal.proposalId }),
      });
      const approveData = (await approveRes.json().catch(() => null)) as {
        error?: string;
        grant?: { grantId: string };
      } | null;
      if (!approveRes.ok || !approveData?.grant?.grantId) {
        setErrorBanner(approveData?.error || `Approve rejected (${approveRes.status}).`);
        return;
      }

      const execRes = await fetch("/api/workforce/action-review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "execute",
          workspaceRoot,
          proposalId: proposal.proposalId,
          grantId: approveData.grant.grantId,
          workerId: "hub-ui",
          args: liveArgs,
          targetSha: proposal.targetSha,
        }),
      });
      const execData = (await execRes.json().catch(() => null)) as {
        error?: string;
        receipt?: { receiptId: string };
      } | null;
      if (!execRes.ok) {
        setErrorBanner(execData?.error || `Execute rejected (${execRes.status}).`);
        return;
      }
      setStatusMessage(
        `Applied ${proposal.normalizedTarget || proposal.tool} (${execData?.receipt?.receiptId || "receipt"}).`
      );
      broadcastWorkforceSync(workspaceRoot);
      await refresh(true);
    } catch {
      setIsOffline(true);
      setErrorBanner("Network error while applying action. Check receipts after reconnect.");
    } finally {
      setBusy(proposal.proposalId, false);
    }
  };

  const handleUndo = async (receipt: HubActionReceipt) => {
    if (!workspaceRoot) return;
    setBusy(receipt.receiptId, true);
    setErrorBanner(null);
    setStatusMessage(null);
    try {
      const res = await fetch("/api/workforce/action-review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "undo", workspaceRoot, receiptId: receipt.receiptId }),
      });
      const data = (await res.json().catch(() => null)) as { error?: string; status?: string } | null;
      if (!res.ok) {
        setErrorBanner(data?.error || `Undo rejected (${res.status}).`);
        return;
      }
      setStatusMessage(`Undone receipt ${receipt.receiptId} (${data?.status || "completed"}).`);
      broadcastWorkforceSync(workspaceRoot);
      await refresh(true);
    } catch {
      setIsOffline(true);
      setErrorBanner("Network error while undoing receipt.");
    } finally {
      setBusy(receipt.receiptId, false);
    }
  };

  const handleAcceptSuggestion = async (suggestion: HubInboxSuggestion) => {
    if (!workspaceRoot) return;
    setBusy(suggestion.suggestionId, true);
    setErrorBanner(null);
    setStatusMessage(null);
    try {
      const res = await fetch("/api/workforce/inbox", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "run",
          workspaceRoot,
          suggestionId: suggestion.suggestionId,
          liveEvidenceValid: true,
          hasRequiredPermission: true,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        error?: string;
        reason?: string;
        job?: { enqueuedJobId?: string };
      } | null;
      if (!res.ok) {
        setErrorBanner(data?.reason || data?.error || `Accept rejected (${res.status}).`);
        await refresh(true);
        return;
      }
      setStatusMessage(`Accepted suggestion (${data?.job?.enqueuedJobId || "queued"}).`);
      broadcastWorkforceSync(workspaceRoot);
      await refresh(true);
    } catch {
      setIsOffline(true);
      setErrorBanner("Connection dropped after submit. Reconnect and refresh before retrying.");
    } finally {
      setBusy(suggestion.suggestionId, false);
    }
  };

  const handleDismissSuggestion = async (suggestion: HubInboxSuggestion) => {
    if (!workspaceRoot) return;
    setBusy(suggestion.suggestionId, true);
    setErrorBanner(null);
    try {
      const res = await fetch("/api/workforce/inbox", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "dismiss", workspaceRoot, suggestionId: suggestion.suggestionId }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        setErrorBanner(data?.error || `Dismiss rejected (${res.status}).`);
        return;
      }
      broadcastWorkforceSync(workspaceRoot);
      await refresh(true);
    } finally {
      setBusy(suggestion.suggestionId, false);
    }
  };

  return {
    proposals,
    receipts,
    suggestions,
    argsDrafts,
    setArgsDrafts,
    busyIds,
    loading,
    errorBanner,
    statusMessage,
    isOffline,
    refresh,
    handleApproveAndExecute,
    handleUndo,
    handleAcceptSuggestion,
    handleDismissSuggestion,
  };
}
