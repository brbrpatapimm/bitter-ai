"use client";

import * as React from "react";
import Link from "next/link";
import { Logo } from "@/components/logo";
import { ThemeToggle } from "@/components/theme-toggle";
import { DesktopWindowControls } from "@/components/desktop-window-controls";
import { isTauriDesktop } from "@/lib/tauri";
import { cn } from "@/lib/utils";

export function PublicHeader({
  rightSlot,
  maxWidthClass = "max-w-6xl",
}: {
  rightSlot?: React.ReactNode;
  maxWidthClass?: string;
}) {
  const [isDesktop, setIsDesktop] = React.useState(false);

  React.useEffect(() => {
    if (isTauriDesktop()) setIsDesktop(true);
  }, []);

  return (
    <header
      data-tauri-drag-region="deep"
      className="border-b border-border bg-sidebar/90 backdrop-blur-md select-none"
    >
      <div
        className={cn(
          "mx-auto flex items-center justify-between",
          isDesktop ? "h-10 max-w-none px-3" : cn("h-14 px-6", maxWidthClass)
        )}
      >
        <Link href="/" className="inline-flex items-center">
          <Logo variant="wordmark" size={isDesktop ? 18 : 20} />
        </Link>

        <div className="flex items-center gap-1.5">
          <ThemeToggle />
          {rightSlot}
          <DesktopWindowControls />
        </div>
      </div>
    </header>
  );
}
