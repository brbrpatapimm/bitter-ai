import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Slot } from "radix-ui";
import type { Tone } from "@/lib/tones";

const buttonVariants = cva(
  "relative inline-flex shrink-0 items-center justify-center gap-2 rounded-lg text-sm font-medium whitespace-nowrap outline-none select-none transition-[background-color,color,border-color,box-shadow,transform,opacity] duration-150 ease-[var(--motion-ease-snappy)] active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-ring/45 focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:stroke-[1.5] [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.16)] hover:bg-primary/90",
        solid:
          "bg-primary text-primary-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.16)] hover:bg-primary/90",
        soft: "border border-input bg-secondary/80 text-foreground hover:border-control-border-hover hover:bg-secondary",
        destructive:
          "bg-destructive text-destructive-foreground hover:bg-destructive/90",
        outline:
          "border border-input bg-card text-foreground hover:border-control-border-hover hover:bg-secondary",
        secondary:
          "border border-input bg-secondary text-secondary-foreground hover:border-control-border-hover hover:bg-secondary/80",
        ghost:
          "text-text-secondary hover:bg-secondary/75 hover:text-foreground",
        link: "text-foreground underline-offset-4 hover:underline active:scale-100",
      },
      size: {
        default: "min-h-11 px-4 py-2 has-[>svg]:px-3.5",
        md: "min-h-11 px-4 py-2 has-[>svg]:px-3.5",
        xs: "h-7 gap-1 rounded-md px-2.5 text-xs after:absolute after:-inset-y-2 after:-inset-x-1 after:content-[''] has-[>svg]:px-2 [&_svg:not([class*='size-'])]:size-3.5",
        sm: "h-9 gap-1.5 rounded-lg px-3 text-[13px] after:absolute after:-inset-y-1 after:inset-x-0 after:content-[''] has-[>svg]:px-2.5",
        lg: "min-h-11 rounded-xl px-5 text-sm has-[>svg]:px-4",
        icon: "size-9 rounded-lg after:absolute after:-inset-1 after:content-['']",
        "icon-xs": "size-7 rounded-md after:absolute after:-inset-2 after:content-[''] [&_svg:not([class*='size-'])]:size-3.5",
        "icon-sm": "size-8 rounded-lg after:absolute after:-inset-1.5 after:content-['']",
        "icon-lg": "size-11 rounded-lg",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

export type ButtonSize = NonNullable<VariantProps<typeof buttonVariants>["size"]>;
export type ButtonRadius = "none" | "sm" | "md" | "lg" | "full";

const RADIUS_CLASS: Record<ButtonRadius, string> = {
  none: "rounded-none",
  sm: "rounded-md",
  md: "rounded-lg",
  lg: "rounded-xl",
  full: "rounded-full",
};

export type ButtonProps = React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
    tone?: Tone;
    radius?: ButtonRadius | string;
    loading?: boolean;
    loadingText?: React.ReactNode;
    leftIcon?: React.ReactNode;
    rightIcon?: React.ReactNode;
    spinner?: React.ReactNode;
    color?: string;
    classNames?: Record<string, string>;
  };

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  tone,
  radius,
  loading = false,
  loadingText,
  leftIcon,
  rightIcon,
  spinner,
  color,
  classNames: _classNames,
  disabled,
  children,
  ...props
}: ButtonProps) {
  void _classNames;
  void color;
  const Comp = asChild ? Slot.Root : "button";
  const radiusClass =
    radius && radius in RADIUS_CLASS ? RADIUS_CLASS[radius as ButtonRadius] : undefined;
  const toneClass =
    tone === "danger" && variant !== "destructive"
      ? "text-destructive hover:bg-destructive/10 hover:text-destructive"
      : undefined;

  if (asChild) {
    return (
      <Comp
        data-slot="button"
        data-variant={variant}
        data-size={size}
        className={cn(buttonVariants({ variant, size }), radiusClass, toneClass, className)}
        {...props}
      >
        {children}
      </Comp>
    );
  }

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      data-loading={loading || undefined}
      disabled={disabled || loading}
      className={cn(buttonVariants({ variant, size }), radiusClass, toneClass, className)}
      {...props}
    >
      {loading ? (spinner ?? <Loader2 className="size-3.5 animate-spin" />) : leftIcon}
      {loading && loadingText ? loadingText : children}
      {!loading && rightIcon}
    </Comp>
  );
}

export { Button, buttonVariants };
