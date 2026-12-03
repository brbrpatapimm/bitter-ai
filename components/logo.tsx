import * as React from "react";
import { cn } from "@/lib/utils";

interface LogoProps {
  variant?: "icon" | "wordmark";
  size?: number;
  className?: string;
}

export function Logo({ variant = "wordmark", size = 22, className }: LogoProps) {
  return (
    <span className={cn("inline-flex items-center gap-2 select-none", className)}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/bitter-icon.png"
        alt="Bitter AI"
        width={size}
        height={size}
        draggable={false}
        style={{ width: size, height: size }}
        className="shrink-0 object-contain"
      />
      {variant === "wordmark" && (
        <span className="font-sans text-[15px] font-medium tracking-[-0.01em] text-foreground">
          Bitter AI
        </span>
      )}
    </span>
  );
}
