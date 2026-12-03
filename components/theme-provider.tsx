"use client";

import * as React from "react";
import { MotionConfig } from "motion/react";
import { ThemeProvider as NextThemesProvider } from "next-themes";
import { UIProvider } from "@/lib/ui-config";
import { springs } from "@/lib/motion";

export function ThemeProvider({
  children,
  ...props
}: React.ComponentProps<typeof NextThemesProvider>) {
  return (
    <NextThemesProvider {...props}>
      <MotionConfig reducedMotion="never" transition={springs.smooth}>
        <UIProvider locale="id-ID">{children}</UIProvider>
      </MotionConfig>
    </NextThemesProvider>
  );
}
