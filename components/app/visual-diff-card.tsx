"use client";

import * as React from "react";
import { Columns2, Layers, SlidersHorizontal } from "lucide-react";
import { cn } from "@/lib/utils";
import type { VisualDiffItem } from "@/lib/types";

type DiffMode = "slider" | "side-by-side" | "diff";

export function VisualDiffCard({ item }: { item: VisualDiffItem }) {
  const [mode, setMode] = React.useState<DiffMode>("slider");
  const [splitPct, setSplitPct] = React.useState(50);
  const [diffStats, setDiffStats] = React.useState<{
    changedPct: number;
    heatmapUrl: string;
  } | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    const imgA = new Image();
    const imgB = new Image();
    let loaded = 0;

    const computeDiff = () => {
      if (cancelled) return;
      const w = Math.min(640, Math.max(imgA.naturalWidth || 320, imgB.naturalWidth || 320));
      const h = Math.min(400, Math.max(imgA.naturalHeight || 180, imgB.naturalHeight || 180));
      if (w <= 0 || h <= 0) return;

      const cA = document.createElement("canvas");
      const cB = document.createElement("canvas");
      const cOut = document.createElement("canvas");
      cA.width = cB.width = cOut.width = w;
      cA.height = cB.height = cOut.height = h;

      const ctxA = cA.getContext("2d");
      const ctxB = cB.getContext("2d");
      const ctxOut = cOut.getContext("2d");
      if (!ctxA || !ctxB || !ctxOut) return;

      ctxA.drawImage(imgA, 0, 0, w, h);
      ctxB.drawImage(imgB, 0, 0, w, h);

      const dA = ctxA.getImageData(0, 0, w, h).data;
      const dB = ctxB.getImageData(0, 0, w, h).data;
      const out = ctxOut.createImageData(w, h);
      const dO = out.data;

      let changed = 0;
      const total = w * h;
      for (let i = 0; i < dA.length; i += 4) {
        const delta =
          Math.abs(dA[i] - dB[i]) +
          Math.abs(dA[i + 1] - dB[i + 1]) +
          Math.abs(dA[i + 2] - dB[i + 2]);
        if (delta > 36) {
          changed++;
          // High-contrast monochrome highlight for changed pixels
          dO[i] = 245;
          dO[i + 1] = 245;
          dO[i + 2] = 245;
          dO[i + 3] = 255;
        } else {
          // Dimmed grayscale baseline for unchanged pixels
          const gray = Math.round((dB[i] + dB[i + 1] + dB[i + 2]) / 9);
          dO[i] = gray;
          dO[i + 1] = gray;
          dO[i + 2] = gray;
          dO[i + 3] = 255;
        }
      }

      ctxOut.putImageData(out, 0, 0);
      const changedPct = Math.round((changed / Math.max(1, total)) * 1000) / 10;
      setDiffStats({
        changedPct,
        heatmapUrl: cOut.toDataURL("image/png"),
      });
    };

    const onLoad = () => {
      loaded += 1;
      if (loaded === 2) computeDiff();
    };
    imgA.onload = onLoad;
    imgB.onload = onLoad;
    imgA.src = item.beforeDataUrl;
    imgB.src = item.afterDataUrl;

    return () => {
      cancelled = true;
    };
  }, [item.beforeDataUrl, item.afterDataUrl]);

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3.5 py-2 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <SlidersHorizontal className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate font-medium text-foreground">{item.title}</span>
          {diffStats && (
            <span className="rounded-full border border-border bg-secondary/70 px-2 py-0.5 font-mono text-[10px] text-foreground">
              {diffStats.changedPct}% changed
            </span>
          )}
        </div>

        <div className="inline-flex items-center rounded-md border border-border bg-background p-0.5 text-[11px]">
          {(
            [
              { id: "slider", label: "Slider", icon: SlidersHorizontal },
              { id: "side-by-side", label: "Split", icon: Columns2 },
              { id: "diff", label: "Pixel Diff", icon: Layers },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = mode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setMode(tab.id)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-sm px-2 py-0.5 transition-colors",
                  active
                    ? "bg-secondary font-medium text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Icon className="size-3" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="bg-background/80 p-2.5">
        {mode === "slider" && (
          <div className="space-y-2">
            <div className="relative overflow-hidden rounded-lg border border-border bg-background select-none">
              {/* After layer (base) */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={item.afterDataUrl}
                alt={item.afterLabel}
                className="block max-h-[380px] w-full object-contain"
              />
              {/* Before layer (clipped) */}
              <div
                className="pointer-events-none absolute inset-0 overflow-hidden"
                style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={item.beforeDataUrl}
                  alt={item.beforeLabel}
                  className="block h-full w-full object-contain"
                />
              </div>
              {/* Divider line */}
              <div
                className="pointer-events-none absolute inset-y-0 w-0.5 bg-foreground shadow"
                style={{ left: `${splitPct}%` }}
              />
              <span className="pointer-events-none absolute top-2 left-2 rounded bg-background/85 px-1.5 py-0.5 font-mono text-[10px] text-foreground border border-border">
                Before · {item.beforeLabel}
              </span>
              <span className="pointer-events-none absolute top-2 right-2 rounded bg-background/85 px-1.5 py-0.5 font-mono text-[10px] text-foreground border border-border">
                After · {item.afterLabel}
              </span>
            </div>

            <div className="flex items-center gap-2 px-1">
              <span className="font-mono text-[10px] text-muted-foreground">Before</span>
              <input
                type="range"
                min={0}
                max={100}
                value={splitPct}
                onChange={(e) => setSplitPct(Number(e.target.value))}
                className="h-1.5 flex-1 cursor-pointer accent-foreground"
                aria-label="Visual diff slider"
              />
              <span className="font-mono text-[10px] text-muted-foreground">After</span>
            </div>
          </div>
        )}

        {mode === "side-by-side" && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="overflow-hidden rounded-lg border border-border bg-background">
              <div className="border-b border-border px-2.5 py-1 font-mono text-[10px] text-muted-foreground">
                Before · {item.beforeLabel}
              </div>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={item.beforeDataUrl}
                alt={item.beforeLabel}
                className="max-h-[300px] w-full object-contain"
              />
            </div>
            <div className="overflow-hidden rounded-lg border border-border bg-background">
              <div className="border-b border-border px-2.5 py-1 font-mono text-[10px] text-muted-foreground">
                After · {item.afterLabel}
              </div>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={item.afterDataUrl}
                alt={item.afterLabel}
                className="max-h-[300px] w-full object-contain"
              />
            </div>
          </div>
        )}

        {mode === "diff" && (
          <div className="overflow-hidden rounded-lg border border-border bg-background">
            {diffStats?.heatmapUrl ? (
              <>
                <div className="border-b border-border px-2.5 py-1 font-mono text-[10px] text-muted-foreground">
                  White pixels = changed regions ({diffStats.changedPct}% delta)
                </div>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={diffStats.heatmapUrl}
                  alt="Pixel diff map"
                  className="max-h-[360px] w-full object-contain"
                />
              </>
            ) : (
              <div className="py-10 text-center text-xs text-muted-foreground">
                Computing pixel diff...
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
