"use client";

import * as React from "react";
import { RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { formatMicroCurrency, type UsageLedgerSummary } from "@/lib/metrics/usage-ledger";

export function HubUsageDashboard({ workspaceRoot }: { workspaceRoot: string | null }) {
  const [summary, setSummary] = React.useState<UsageLedgerSummary | null>(null);
  const [loading, setLoading] = React.useState(false);

  const refresh = React.useCallback(async () => {
    if (!workspaceRoot) return;
    setLoading(true);
    try {
      const res = await fetch(
        `/api/workforce/usage?workspaceRoot=${encodeURIComponent(workspaceRoot)}`,
        { cache: "no-store" }
      );
      if (!res.ok) return;
      const data = (await res.json()) as { summary: UsageLedgerSummary };
      setSummary(data.summary);
    } finally {
      setLoading(false);
    }
  }, [workspaceRoot]);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!workspaceRoot) return null;

  const currencies = Object.entries(summary?.totalsByCurrencyMicro ?? {});

  return (
    <section
      role="region"
      aria-label="Usage and cost ledger"
      className="space-y-3 rounded-xl border border-border bg-card/50 p-4 text-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="font-medium text-foreground">Cost, Context &amp; Fallback Ledger</div>
        <Button size="sm" variant="outline" disabled={loading} onClick={() => void refresh()} className="h-7 gap-1 text-xs">
          <RefreshCw className={cn("size-3", loading && "animate-spin")} />
          Refresh
        </Button>
      </div>

      {!summary || summary.totalLogicalRequests === 0 ? (
        <p className="text-muted-foreground">No provider usage events recorded yet.</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            <div className="rounded-lg border border-border/70 bg-background/60 p-2.5">
              <div className="text-[10.5px] text-muted-foreground">Logical requests</div>
              <div className="font-mono text-base font-semibold text-foreground">{summary.totalLogicalRequests}</div>
            </div>
            <div className="rounded-lg border border-border/70 bg-background/60 p-2.5">
              <div className="text-[10.5px] text-muted-foreground">Cache hits / Fallbacks</div>
              <div className="font-mono text-base font-semibold text-foreground">
                {summary.cacheHits} / {summary.fallbackCount}
              </div>
            </div>
            <div className="rounded-lg border border-border/70 bg-background/60 p-2.5">
              <div className="text-[10.5px] text-muted-foreground">Unknown / Partial</div>
              <div className="font-mono text-base font-semibold text-foreground">
                {summary.unknownCostCount + summary.partialUsageCount}
              </div>
            </div>
            <div className="rounded-lg border border-border/70 bg-background/60 p-2.5">
              <div className="text-[10.5px] text-muted-foreground">Totals by currency</div>
              <div className="space-y-0.5 font-mono text-[11px] text-foreground">
                {currencies.length === 0 ? (
                  <span>unknown</span>
                ) : (
                  currencies.map(([cur, micro]) => (
                    <div key={cur} data-currency-total={cur}>
                      {formatMicroCurrency(micro, cur)}
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {summary.fallbacks.length > 0 && (
            <div className="space-y-1 text-[11px]">
              <div className="text-muted-foreground">Fallback reasons</div>
              {summary.fallbacks.map((fb) => (
                <div key={fb.requestId} className="font-mono text-foreground/90">
                  {fb.modelRequested} → {fb.modelActual} ({fb.reason})
                </div>
              ))}
            </div>
          )}

          <div className="space-y-1">
            {summary.rows.map((r) => (
              <div
                key={r.requestId}
                data-usage-request={r.requestId}
                className="flex flex-wrap items-center justify-between gap-2 rounded border border-border/60 bg-background/50 px-2 py-1 font-mono text-[10.5px]"
              >
                <span>
                  {r.requestId} · {r.agentRole} · {r.modelActual}
                </span>
                <span className={r.costStatus === "exact" ? "text-[#8ab89d]" : "text-[#d6b277]"}>
                  {r.costStatus === "exact"
                    ? formatMicroCurrency(r.costMicro, r.currency)
                    : r.costStatus === "partial_usage"
                      ? "unknown (partial usage)"
                      : "unknown (missing rate)"}
                </span>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
