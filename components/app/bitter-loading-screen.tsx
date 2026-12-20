"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { CARD_H, CARD_W, WIN_H, WIN_W } from "@/components/app/loading/canvas-fx";
import { renderLoadingCardFrame } from "@/components/app/loading/canvas-frame";

export interface BitterLoadingScreenProps {
  /** Controlled progress 0..100; omit for smooth indeterminate progress (e.g. SSR loading.tsx). */
  progress?: number;
  /** Subtitle text under "Bitter AI". */
  statusText?: string;
  /** True right before entering workspace — unleashes the 820ms Hekireki Issen Slash + 37° Blade-Split Finale. */
  leaving?: boolean;
  className?: string;
}

export function BitterLoadingScreen({
  progress,
  statusText = "Preparing workspace",
  leaving = false,
  className,
}: BitterLoadingScreenProps) {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const [canvasReady, setCanvasReady] = React.useState(false);
  const [backdropFading, setBackdropFading] = React.useState(false);

  const progressRef = React.useRef<number | undefined>(progress);
  const statusRef = React.useRef<string>(statusText);
  const leavingRef = React.useRef<boolean>(leaving);
  const slashStartedAtRef = React.useRef<number | null>(null);

  React.useEffect(() => { progressRef.current = progress; }, [progress]);
  React.useEffect(() => { statusRef.current = statusText; }, [statusText]);

  React.useEffect(() => {
    leavingRef.current = leaving;
    if (leaving) {
      if (slashStartedAtRef.current === null) slashStartedAtRef.current = performance.now();
      const fadeTimer = window.setTimeout(() => setBackdropFading(true), 540);
      return () => window.clearTimeout(fadeTimer);
    }
    slashStartedAtRef.current = null;
    setBackdropFading(false);
  }, [leaving]);

  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const buf = document.createElement("canvas");
    const bctx = buf.getContext("2d");
    if (!bctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    canvas.width = Math.round(WIN_W * dpr);
    canvas.height = Math.round(WIN_H * dpr);
    buf.width = Math.round(CARD_W * dpr);
    buf.height = Math.round(CARD_H * dpr);

    const imgStart = new Image();
    imgStart.src = "/splash/ronin-start.jpg";
    const imgSlash = new Image();
    imgSlash.src = "/splash/ronin-slash.jpg";

    const mountedAt = performance.now();
    let rafId = 0;
    let signaledReady = false;

    const tick = (now: number) => {
      const slashElapsed =
        slashStartedAtRef.current === null ? -1 : now - slashStartedAtRef.current;

      renderLoadingCardFrame({
        ctx, bctx, buf, dpr, now, mountedAt, slashElapsed,
        progress: progressRef.current,
        statusText: statusRef.current,
        imgStart, imgSlash,
        onImageReady: () => {
          if (!signaledReady) {
            signaledReady = true;
            setCanvasReady(true);
          }
        },
      });

      if (slashElapsed < 840) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  const isControlled = typeof progress === "number";
  const clamped = isControlled ? Math.max(6, Math.min(100, Math.round(progress))) : 0;

  return (
    <div
      role="status"
      aria-busy={!leaving}
      aria-label="Loading Bitter AI workspace"
      data-tauri-drag-region="deep"
      className={cn(
        "bitter-loading-motion fixed inset-0 z-[1200] flex items-center justify-center bg-background p-4 text-foreground select-none transition-opacity duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)]",
        backdropFading && "pointer-events-none opacity-0",
        className
      )}
    >
      <span className="sr-only">Loading Bitter AI workspace</span>

      <div className="relative flex h-[200px] w-[396px] max-w-full items-center justify-center">
        {!canvasReady && (
          <div className="flex h-[168px] w-[364px] max-w-full flex-row items-center overflow-hidden rounded-[18px] border border-white/[0.12] bg-[#0F0F11] pr-5 pl-2 shadow-[0_14px_34px_rgba(0,0,0,0.54)]">
            <div className="flex h-[152px] w-[152px] shrink-0 items-center justify-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/splash/ronin-start.jpg"
                alt=""
                width={152}
                height={152}
                className="h-[152px] w-[152px] object-contain mix-blend-lighten"
              />
            </div>
            <div className="flex min-w-0 flex-1 flex-col justify-center">
              <div className="text-[16px] leading-tight font-bold tracking-[-0.015em] text-[#f7f7fa]">
                Bitter AI
              </div>
              <div className="mt-1 truncate text-[11.5px] text-[#9597a6]">{statusText}</div>
              <div aria-hidden="true" className="mt-4 flex items-center gap-2">
                <div className="relative h-[3px] flex-1 rounded-full bg-white/[0.10]">
                  <div
                    className={cn(
                      "relative h-full rounded-full bg-gradient-to-r from-white/25 via-zinc-200 to-white",
                      !isControlled && "bitter-wise-moose-bar"
                    )}
                    style={isControlled ? { width: `${clamped}%` } : undefined}
                  >
                    <span className="bitter-comet-head absolute -right-[2px] top-1/2 h-[6px] w-[6px] rounded-full bg-white shadow-[0_0_9px_rgba(255,255,255,0.90)]" />
                  </div>
                </div>
                <span className="min-w-[30px] text-right font-mono text-[10.5px] font-semibold text-white/88 tabular-nums">
                  {isControlled ? `${clamped}%` : "…"}
                </span>
              </div>
            </div>
          </div>
        )}

        <canvas
          ref={canvasRef}
          width={WIN_W}
          height={WIN_H}
          className={cn(
            "block h-[200px] w-[396px] max-w-full",
            !canvasReady && "pointer-events-none absolute inset-0 opacity-0"
          )}
        />
      </div>
    </div>
  );
}
