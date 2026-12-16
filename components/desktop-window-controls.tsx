"use client";

import * as React from "react";
import { Copy, Minus, Square, X } from "lucide-react";
import {
  isTauriDesktop,
  windowClose,
  windowIsMaximized,
  windowMinimize,
  windowToggleMaximize,
} from "@/lib/tauri";
import { cn } from "@/lib/utils";

export function DesktopWindowControls({ className }: { className?: string }) {
  const [mountedDesktop, setMountedDesktop] = React.useState(false);
  const [maximized, setMaximized] = React.useState(false);

  React.useEffect(() => {
    if (!isTauriDesktop()) return;
    setMountedDesktop(true);

    const syncMax = () => {
      windowIsMaximized()
        .then((val) => setMaximized(Boolean(val)))
        .catch(() => {});
    };

    syncMax();
    window.addEventListener("resize", syncMax);
    return () => window.removeEventListener("resize", syncMax);
  }, []);

  if (!mountedDesktop) return null;

  return (
    <div
      data-tauri-drag-region="false"
      className={cn("ml-1 flex items-center border-l border-border pl-1.5", className)}
    >
      <button
        type="button"
        aria-label="Minimize window"
        title="Minimize"
        onClick={() => windowMinimize().catch(() => {})}
        className="flex h-7 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors duration-120 ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-secondary hover:text-foreground"
      >
        <Minus className="size-3.5 stroke-[1.5]" />
      </button>
      <button
        type="button"
        aria-label={maximized ? "Restore window" : "Maximize window"}
        title={maximized ? "Restore" : "Maximize"}
        onClick={() => {
          windowToggleMaximize()
            .then((val) => setMaximized(Boolean(val)))
            .catch(() => {});
        }}
        className="flex h-7 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors duration-120 ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-secondary hover:text-foreground"
      >
        {maximized ? (
          <Copy className="size-3 rotate-180 stroke-[1.5]" />
        ) : (
          <Square className="size-3 stroke-[1.5]" />
        )}
      </button>
      <button
        type="button"
        aria-label="Close window"
        title="Close"
        onClick={() => windowClose().catch(() => {})}
        className="flex h-7 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors duration-120 ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-destructive hover:text-white"
      >
        <X className="size-3.5 stroke-[1.5]" />
      </button>
    </div>
  );
}
