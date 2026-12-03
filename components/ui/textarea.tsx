import * as React from "react";
import { cn } from "@/lib/utils";

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-14 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-foreground transition-[border-color,background-color,box-shadow] duration-150 ease-[var(--ease-out)] outline-none placeholder:text-muted-foreground hover:border-control-border-hover focus-visible:border-control-border-hover focus-visible:ring-2 focus-visible:ring-ring/35 disabled:cursor-not-allowed disabled:opacity-45 aria-invalid:border-destructive",
        className
      )}
      {...props}
    />
  );
}

export { Textarea };
