"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";

export default function RootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-background px-4 text-center text-foreground">
      <div className="w-full max-w-md space-y-3 rounded-xl border border-border bg-card p-6">
        <h1 className="text-base font-medium">Something went wrong</h1>
        <p className="break-words font-mono text-xs text-muted-foreground">
          {error.message || "Client-side exception"}
        </p>
        <div className="flex justify-center gap-2 pt-2">
          <Button size="sm" onClick={() => reset()}>
            Reload
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => window.location.reload()}
          >
            Full refresh
          </Button>
        </div>
      </div>
    </div>
  );
}
