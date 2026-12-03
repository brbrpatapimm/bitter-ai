import * as React from "react";
import { cn } from "@/lib/utils";

export function Kbd({
  className,
  children,
  ...props
}: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded-md border border-border bg-secondary/80 px-1.5 font-mono text-[11px] leading-none font-normal text-muted-foreground select-none shadow-[var(--surface-highlight)]",
        className
      )}
      {...props}
    >
      {children}
    </kbd>
  );
}
