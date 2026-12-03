import * as React from "react";
import { cn } from "@/lib/utils";

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "h-11 w-full min-w-0 rounded-lg border border-input bg-card px-3 py-2 text-sm text-foreground transition-[border-color,background-color,box-shadow] duration-150 ease-[var(--ease-out)] outline-none selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground hover:border-control-border-hover focus-visible:border-control-border-hover focus-visible:ring-2 focus-visible:ring-ring/35 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-45 aria-invalid:border-destructive",
        className
      )}
      {...props}
    />
  );
}

export { Input };
