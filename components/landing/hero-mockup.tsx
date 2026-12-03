"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Check,
  FileCode2,
  Folder,
  Inbox,
  PanelRight,
  Play,
  Plus,
  Search,
  Settings,
  Terminal as TerminalIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Kbd } from "@/components/ui/kbd";
import { Separator } from "@/components/ui/separator";

interface Scenario {
  id: string;
  title: string;
  workspace: string;
  model: string;
  prompt: string;
  summary: string;
  file: string;
  stats: { add: number; del: number };
  diffLines: Array<{ type: "add" | "del" | "ctx"; text: string }>;
  command: string;
  terminalOut: string[];
}

const SCENARIOS: Scenario[] = [
  {
    id: "rate-limit",
    title: "Add API rate limiter",
    workspace: "api-service",
    model: "Balanced · qwen3-coder",
    prompt: "Add a sliding window limiter in src/limit.ts and run unit tests",
    summary:
      "I checked the auth middleware and prepared a per-IP request limiter module in src/limit.ts.",
    file: "src/limit.ts",
    stats: { add: 14, del: 2 },
    diffLines: [
      { type: "ctx", text: "export interface LimitResult { allowed: boolean; remaining: number }" },
      { type: "del", text: "export function allowRequest() { return true; }" },
      { type: "add", text: "export function allowRequest(hits: number, max = 60): LimitResult {" },
      { type: "add", text: "  const remaining = Math.max(0, max - hits - 1);" },
      { type: "add", text: "  return { allowed: hits < max, remaining };" },
      { type: "add", text: "}" },
    ],
    command: "npx vitest run src/limit.test.ts",
    terminalOut: [
      "RUN  v3.1.2 C:/Projects/api-service",
      " ✓ src/limit.test.ts (4 tests) 18ms",
      "Test Files  1 passed (1)",
    ],
  },
  {
    id: "pg-index",
    title: "Optimize message query index",
    workspace: "supabase-db",
    model: "Smartest · deepseek-r1",
    prompt: "Inspect slow queries on the messages table and create a composite index",
    summary:
      "Filtering by conversation_id ordered by created_at needs a composite index to avoid sequential scans.",
    file: "migrations/004_messages_idx.sql",
    stats: { add: 5, del: 0 },
    diffLines: [
      { type: "add", text: "CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_messages_conv_created" },
      { type: "add", text: "  ON public.messages (conversation_id, created_at DESC);" },
    ],
    command: "supabase db lint --local",
    terminalOut: [
      "Inspecting schema public...",
      "No lint issues found (0 warnings, 0 errors)",
    ],
  },
  {
    id: "local-cli",
    title: "Audit packages in Downloads",
    workspace: "Downloads",
    model: "Fast · llama-3.3-70b",
    prompt: "Inspect the Node project in this local folder and verify a clean build",
    summary:
      "Read local package.json and updated the typecheck script before running the build.",
    file: "package.json",
    stats: { add: 2, del: 1 },
    diffLines: [
      { type: "ctx", text: '  "scripts": {' },
      { type: "del", text: '    "check": "tsc"' },
      { type: "add", text: '    "check": "tsc --noEmit && eslint ."' },
      { type: "ctx", text: "  }" },
    ],
    command: "npm run check",
    terminalOut: [
      "> bitter-ai@0.1.0 check",
      "> tsc --noEmit && eslint .",
      "Done in 2.4s · exit 0",
    ],
  },
];

export function HeroMockup() {
  const [activeId, setActiveId] = React.useState<string>(SCENARIOS[0].id);
  const [activeTab, setActiveTab] = React.useState<"chat" | "diff" | "terminal">("chat");
  const [appliedMap, setAppliedMap] = React.useState<Record<string, boolean>>({});
  const [ranMap, setRanMap] = React.useState<Record<string, boolean>>({});

  const scenario = SCENARIOS.find((s) => s.id === activeId) ?? SCENARIOS[0];
  const isApplied = Boolean(appliedMap[scenario.id]);
  const isRan = Boolean(ranMap[scenario.id]);

  return (
    <div className="w-full overflow-hidden rounded-2xl border border-border bg-card shadow-[var(--floating-shadow)]">
      {/* Window Chrome */}
      <div className="flex h-10 items-center justify-between border-b border-border bg-sidebar px-3.5 select-none">
        <div className="flex items-center gap-2">
          <Logo variant="icon" size={18} />
          <span className="text-[13px] font-medium text-foreground">Bitter AI</span>
          <span className="text-muted-foreground">/</span>
          <span className="font-mono text-xs text-muted-foreground">
            {scenario.workspace}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <span className="hidden h-6 items-center gap-1 rounded-md border border-border bg-card px-2 text-[11px] text-muted-foreground md:inline-flex">
            <Search className="size-3 stroke-[1.5]" />
            <span>⌘K</span>
          </span>
          <button
            type="button"
            onClick={() =>
              setActiveTab((t) => (t === "chat" ? "diff" : "chat"))
            }
            className="inline-flex h-6 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-[11px] text-foreground transition-colors duration-150 hover:bg-secondary"
          >
            <PanelRight className="size-3 stroke-[1.5] text-muted-foreground" />
            <span>Open Editor</span>
          </button>
          <Settings className="size-3.5 stroke-[1.5] text-muted-foreground" />
        </div>
      </div>

      {/* Main Split Window */}
      <div className="grid min-h-[400px] grid-cols-1 md:grid-cols-[232px_minmax(0,1fr)]">
        {/* Interactive Sidebar */}
        <aside className="flex flex-col justify-between border-b border-border bg-sidebar p-3 select-none md:border-r md:border-b-0">
          <div className="space-y-4">
            <div className="space-y-0.5">
              <div className="flex h-8 items-center justify-between rounded-lg px-2.5 text-[13px] text-text-secondary">
                <span className="inline-flex items-center gap-2">
                  <Inbox className="size-4 stroke-[1.5] text-muted-foreground" />
                  <span>Inbox</span>
                </span>
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  3
                </span>
              </div>
              <div className="flex h-8 items-center gap-2 rounded-lg px-2.5 text-[13px] text-text-secondary">
                <Plus className="size-4 stroke-[1.5] text-muted-foreground" />
                <span>Start conversation</span>
              </div>
            </div>

            <Separator />

            <div className="space-y-1.5">
              <div className="flex items-center justify-between px-2 text-xs text-muted-foreground">
                <span>Interactive sessions</span>
                <Folder className="size-3.5 stroke-[1.5]" />
              </div>

              <div className="space-y-0.5">
                {SCENARIOS.map((item) => {
                  const selected = item.id === scenario.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setActiveId(item.id);
                        setActiveTab("chat");
                      }}
                      className={cn(
                        "relative flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-left text-xs transition-colors duration-150",
                        selected
                          ? "font-medium text-foreground"
                          : "text-text-secondary hover:bg-secondary/50 hover:text-foreground"
                      )}
                    >
                      {selected && (
                        <motion.span
                          layoutId="hero-sidebar-active"
                          transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                          className="surface-active absolute inset-0 rounded-lg border border-border"
                        />
                      )}
                      <span className="relative z-10 truncate">{item.title}</span>
                      {selected && (
                        <span className="relative z-10 ml-2 size-1.5 shrink-0 rounded-full bg-espresso" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="hidden items-center justify-between border-t border-border pt-2.5 font-mono text-[11px] text-muted-foreground md:flex">
            <span className="truncate">{scenario.model}</span>
            <Kbd className="h-4 px-1 text-[10px]">⌘J</Kbd>
          </div>
        </aside>

        {/* Interactive Workspace Area */}
        <div className="flex min-w-0 flex-col bg-background">
          {/* Subheader + Sliding Tab Switch */}
          <div className="flex h-10 items-center justify-between border-b border-border px-4">
            <span className="truncate text-[13px] font-medium text-foreground">
              {scenario.title}
            </span>

            <div className="inline-flex h-7 items-center rounded-lg border border-border bg-card p-0.5">
              {(
                [
                  { id: "chat", label: "Chat" },
                  { id: "diff", label: "Diff" },
                  { id: "terminal", label: "Terminal" },
                ] as const
              ).map((tab) => {
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={cn(
                      "relative h-6 rounded-md px-2.5 text-xs transition-colors duration-150 select-none",
                      active
                        ? "font-medium text-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {active && (
                      <motion.span
                        layoutId="hero-panel-tab"
                        transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                        className="surface-active absolute inset-0 rounded-md"
                      />
                    )}
                    <span className="relative z-10">{tab.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Animated Tab Content */}
          <div className="flex-1 p-5">
            <AnimatePresence mode="wait">
              {activeTab === "chat" && (
                <motion.div
                  key={`${scenario.id}-chat`}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                  className="space-y-4"
                >
                  <div className="flex justify-end">
                    <div className="surface-active max-w-[82%] rounded-xl border border-border px-3.5 py-2 text-[13px] text-foreground">
                      {scenario.prompt}
                    </div>
                  </div>

                  <div className="space-y-3">
                    <p className="text-[13px] leading-relaxed text-text-secondary">
                      {scenario.summary}
                    </p>

                    {/* Proposal Card */}
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs">
                      <div className="flex items-center gap-2">
                        <FileCode2 className="size-4 stroke-[1.5] text-muted-foreground" />
                        <span className="font-mono text-foreground">
                          {scenario.file}
                        </span>
                        <span className="font-mono text-[11px] tabular-nums">
                          <span className="text-positive">+{scenario.stats.add}</span>{" "}
                          {scenario.stats.del > 0 && (
                            <span className="text-destructive">-{scenario.stats.del}</span>
                          )}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => setActiveTab("diff")}
                        >
                          Open Diff
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant={isApplied ? "secondary" : "default"}
                          onClick={() =>
                            setAppliedMap((prev) => ({
                              ...prev,
                              [scenario.id]: !prev[scenario.id],
                            }))
                          }
                        >
                          {isApplied ? (
                            <>
                              <Check className="size-3.5 text-positive" />
                              <span>Applied</span>
                            </>
                          ) : (
                            <span>Apply</span>
                          )}
                        </Button>
                      </div>
                    </div>

                    {/* Command Card */}
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs">
                      <div className="flex items-center gap-2">
                        <TerminalIcon className="size-4 stroke-[1.5] text-muted-foreground" />
                        <code className="font-mono text-foreground">
                          {scenario.command}
                        </code>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {isRan && (
                          <Badge variant="outline" className="text-positive">
                            exit 0
                          </Badge>
                        )}
                        <Button
                          type="button"
                          size="xs"
                          variant={isRan ? "outline" : "secondary"}
                          onClick={() => {
                            setRanMap((prev) => ({ ...prev, [scenario.id]: true }));
                            setActiveTab("terminal");
                          }}
                        >
                          <Play className="size-3.5" />
                          <span>{isRan ? "View output" : "Run"}</span>
                        </Button>
                      </div>
                    </div>
                  </div>
                </motion.div>
              )}

              {activeTab === "diff" && (
                <motion.div
                  key={`${scenario.id}-diff`}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                  className="overflow-hidden rounded-xl border border-border bg-card"
                >
                  <div className="flex h-8 items-center justify-between border-b border-border bg-secondary/40 px-3.5 text-xs">
                    <span className="font-mono text-foreground">{scenario.file}</span>
                    <Button
                      type="button"
                      size="xs"
                      variant={isApplied ? "secondary" : "default"}
                      onClick={() =>
                        setAppliedMap((prev) => ({
                          ...prev,
                          [scenario.id]: !prev[scenario.id],
                        }))
                      }
                    >
                      {isApplied ? "Applied" : "Apply changes"}
                    </Button>
                  </div>
                  <div className="overflow-x-auto py-2.5 font-mono text-xs leading-relaxed">
                    {scenario.diffLines.map((line, idx) => (
                      <div
                        key={idx}
                        className={cn(
                          "px-4 py-0.5 whitespace-pre",
                          line.type === "add" && "bg-positive/10 text-positive",
                          line.type === "del" && "bg-destructive/10 text-destructive",
                          line.type === "ctx" && "text-muted-foreground"
                        )}
                      >
                        <span className="mr-2.5 inline-block w-3 select-none opacity-70">
                          {line.type === "add" ? "+" : line.type === "del" ? "-" : " "}
                        </span>
                        {line.text}
                      </div>
                    ))}
                  </div>
                </motion.div>
              )}

              {activeTab === "terminal" && (
                <motion.div
                  key={`${scenario.id}-terminal`}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                  className="overflow-hidden rounded-xl border border-border bg-sidebar p-4 font-mono text-xs leading-relaxed"
                >
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <span className="text-espresso">$</span>
                    <span className="text-foreground">{scenario.command}</span>
                  </div>
                  <div className="mt-2.5 space-y-1 text-text-secondary">
                    {scenario.terminalOut.map((line, i) => (
                      <div
                        key={i}
                        className={cn(
                          line.includes("✓") || line.includes("exit 0") || line.includes("No lint")
                            ? "text-positive"
                            : "text-text-secondary"
                        )}
                      >
                        {line}
                      </div>
                    ))}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>
    </div>
  );
}
