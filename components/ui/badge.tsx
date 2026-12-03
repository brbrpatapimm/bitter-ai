import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";
import { Slot } from "radix-ui";
import type { Tone } from "@/lib/tones";

const badgeVariants = cva(
  "inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-md border border-transparent px-2 py-0.5 text-[11px] font-normal whitespace-nowrap tabular-nums transition-colors duration-150 [&>svg]:pointer-events-none [&>svg]:size-3 [&>svg]:stroke-[1.5]",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground",
        secondary: "border-border bg-secondary text-text-secondary",
        soft: "border-border bg-secondary/75 text-text-secondary",
        destructive: "bg-destructive/15 text-destructive border-destructive/25",
        outline: "border-border bg-transparent text-text-secondary",
        ghost: "text-muted-foreground",
        link: "text-foreground underline-offset-4 hover:underline",
      },
      size: {
        sm: "px-1.5 py-0 text-[10.5px]",
        md: "px-2 py-0.5 text-[11px]",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "md",
    },
  }
);

function Badge({
  className,
  variant = "default",
  size = "md",
  tone,
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & {
    asChild?: boolean;
    tone?: Tone;
  }) {
  const Comp = asChild ? Slot.Root : "span";
  const toneClass =
    tone === "danger"
      ? "border-destructive/25 bg-destructive/12 text-destructive"
      : tone === "success"
        ? "border-border bg-secondary text-foreground"
        : undefined;

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant, size }), toneClass, className)}
      {...props}
    />
  );
}

export { Badge, badgeVariants };
