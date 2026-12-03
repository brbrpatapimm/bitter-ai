"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { Check, X } from "lucide-react";
import { Logo } from "@/components/logo";

function DesktopDoneInner() {
  const searchParams = useSearchParams();
  const isError = searchParams.get("status") === "error";

  React.useEffect(() => {
    if (!isError) {
      const timer = setTimeout(() => {
        window.close();
      }, 1500);
      return () => clearTimeout(timer);
    }
  }, [isError]);

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-background px-4 text-center text-foreground">
      <div className="w-full max-w-[360px] rounded-xl border border-border bg-card p-6 shadow-[var(--surface-highlight)]">
        <div className="flex justify-center">
          <Logo variant="wordmark" />
        </div>
        <div className="mx-auto mt-5 flex size-10 items-center justify-center rounded-xl border border-border bg-secondary">
          {isError ? (
            <X className="size-5 stroke-[1.5] text-destructive" />
          ) : (
            <Check className="size-5 stroke-[1.5] text-positive" />
          )}
        </div>
        <h1 className="mt-4 text-base font-medium text-foreground">
          {isError ? "Sign-in canceled" : "Sign-in successful"}
        </h1>
        <p className="mt-1.5 text-xs leading-relaxed text-text-secondary">
          {isError
            ? "Please try again from the Bitter AI desktop app"
            : "Return to the Bitter AI window — you can safely close this tab"}
        </p>
      </div>
    </div>
  );
}

export default function DesktopDonePage() {
  return (
    <React.Suspense fallback={<div className="min-h-screen bg-background" />}>
      <DesktopDoneInner />
    </React.Suspense>
  );
}
