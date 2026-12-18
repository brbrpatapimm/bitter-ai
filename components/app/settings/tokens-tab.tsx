"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardSectionHeading } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import { Input } from "@/components/ui/input";
import { presets, springs, staggerDelay } from "@/lib/motion";
import type { CliTokenData } from "@/lib/types";

interface TokensTabProps {
  tokens: CliTokenData[];
  tokenName: string;
  createdPlaintext: string | null;
  loadingTokens: boolean;
  onTokenNameChange: (value: string) => void;
  onCreateToken: () => void;
  onRevokeToken: (id: string) => void;
}

export function TokensTab({
  tokens,
  tokenName,
  createdPlaintext,
  loadingTokens,
  onTokenNameChange,
  onCreateToken,
  onRevokeToken,
}: TokensTabProps) {
  return (
    <motion.div
      key="tokens"
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={springs.smooth}
      className="space-y-3"
    >
      <CardSectionHeading>CLI Tokens</CardSectionHeading>

      <Card className="space-y-4 p-4">
        <div className="flex min-w-0 max-w-[460px] gap-2">
          <Input
            value={tokenName}
            onChange={(e) => onTokenNameChange(e.target.value)}
            placeholder="Device name"
            className="min-w-0 flex-1 text-xs"
          />
          <Button type="button" className="shrink-0 text-xs" onClick={onCreateToken}>
            <Plus className="size-4" />
            <span>Create</span>
          </Button>
        </div>

        <AnimatePresence initial={false}>
          {createdPlaintext && (
            <motion.div
              key="created-token"
              {...presets.collapse}
              className="overflow-hidden"
            >
              <div className="min-w-0 rounded-xl border border-input bg-background p-3.5">
                <p className="text-xs font-medium text-foreground">
                  Shown once — copy this token now.
                </p>
                <div className="mt-2 flex min-w-0 items-center gap-2">
                  <code className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
                    {createdPlaintext}
                  </code>
                  <CopyButton
                    value={createdPlaintext}
                    variant="outline"
                    size="sm"
                    copyLabel="Copy"
                    copiedLabel="Copied"
                    successTone="neutral"
                    className="min-h-11 shrink-0 px-3 text-xs"
                  >
                    Copy
                  </CopyButton>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <div className="divide-y divide-border rounded-xl border border-border bg-background">
          {loadingTokens ? (
            <p className="p-3.5 text-xs text-muted-foreground">Loading...</p>
          ) : tokens.length === 0 ? (
            <p className="p-3.5 text-xs text-muted-foreground">No active tokens</p>
          ) : (
            <AnimatePresence initial={false}>
              {tokens.map((t, idx) => (
                <motion.div
                  key={t.id}
                  layout
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.96 }}
                  transition={{
                    ...springs.smooth,
                    delay: staggerDelay(idx, 0.025),
                  }}
                  className="flex min-h-12 items-center justify-between px-4 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <span className="font-medium text-foreground">{t.name}</span>
                    <span className="ml-2 font-mono text-xs text-muted-foreground">
                      {t.token_prefix}
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="icon-lg"
                    variant="ghost"
                    aria-label={`Revoke ${t.name}`}
                    className="text-muted-foreground hover:text-destructive"
                    onClick={() => onRevokeToken(t.id)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </motion.div>
              ))}
            </AnimatePresence>
          )}
        </div>
      </Card>
    </motion.div>
  );
}
