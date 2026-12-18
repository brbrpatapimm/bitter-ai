"use client";

import * as React from "react";
import { toast } from "sonner";
import type { CliTokenData } from "@/lib/types";

export function useTokensSettings(open: boolean) {
  const [tokens, setTokens] = React.useState<CliTokenData[]>([]);
  const [tokenName, setTokenName] = React.useState("CLI Laptop");
  const [createdPlaintext, setCreatedPlaintext] = React.useState<string | null>(null);
  const [loadingTokens, setLoadingTokens] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    setLoadingTokens(true);
    fetch("/api/cli-tokens")
      .then((r) => (r.ok ? r.json() : { tokens: [] }))
      .then((d) => setTokens(d.tokens ?? []))
      .catch(() => {})
      .finally(() => setLoadingTokens(false));
  }, [open]);

  const handleCreateToken = React.useCallback(async () => {
    const res = await fetch("/api/cli-tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: tokenName.trim() || "CLI" }),
    });
    if (!res.ok) {
      toast.error("Failed to create token");
      return;
    }
    const data = await res.json();
    setCreatedPlaintext(data.plaintext);
    setTokens((prev) => [data.token, ...prev]);
  }, [tokenName]);

  const handleRevokeToken = React.useCallback(async (id: string) => {
    const res = await fetch(`/api/cli-tokens?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (!res.ok) {
      toast.error("Failed to revoke");
      return;
    }
    setTokens((prev) => prev.filter((t) => t.id !== id));
    toast.success("Revoked");
  }, []);

  return {
    tokens,
    tokenName,
    setTokenName,
    createdPlaintext,
    loadingTokens,
    handleCreateToken,
    handleRevokeToken,
  };
}
