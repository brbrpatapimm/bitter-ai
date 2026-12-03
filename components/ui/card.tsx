import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Standard Bitter AI flat subtle card:
 * 1px muted border (`var(--border)` = #262626 dark / #e5e5e7 light),
 * 12px radius (`rounded-xl`), clean `bg-card` surface.
 */
function Card({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card"
      className={cn(
        "rounded-xl border border-border bg-card text-card-foreground",
        className
      )}
      {...props}
    />
  );
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "@container/card-header grid auto-rows-min grid-rows-[auto_auto] items-start gap-1.5 px-4 py-3.5 has-data-[slot=card-action]:grid-cols-[1fr_auto] [.border-b]:border-border",
        className
      )}
      {...props}
    />
  );
}

function CardSectionHeading({
  className,
  ...props
}: React.ComponentProps<"h3">) {
  return (
    <h3
      data-slot="card-section-heading"
      className={cn(
        "text-[15px] font-semibold tracking-[-0.01em] text-foreground",
        className
      )}
      {...props}
    />
  );
}

function CardTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-title"
      className={cn("text-[13.5px] font-medium leading-snug text-foreground", className)}
      {...props}
    />
  );
}

function CardDescription({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="card-description"
      className={cn(
        "max-w-[65ch] text-xs leading-relaxed text-muted-foreground",
        className
      )}
      {...props}
    />
  );
}

function CardRow({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-row"
      className={cn(
        "flex min-h-14 items-center justify-between gap-4 px-4 py-3",
        className
      )}
      {...props}
    />
  );
}

function CardAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-action"
      className={cn(
        "col-start-2 row-span-2 row-start-1 self-start justify-self-end",
        className
      )}
      {...props}
    />
  );
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-content"
      className={cn("px-4 py-3.5", className)}
      {...props}
    />
  );
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn(
        "flex items-center px-4 py-3 [.border-t]:border-border",
        className
      )}
      {...props}
    />
  );
}

export {
  Card,
  CardHeader,
  CardSectionHeading,
  CardRow,
  CardFooter,
  CardTitle,
  CardAction,
  CardDescription,
  CardContent,
};
