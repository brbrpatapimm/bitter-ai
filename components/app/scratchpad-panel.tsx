"use client";

import * as React from "react";
import {
  ArrowDown,
  ArrowUp,
  Code2,
  Download,
  FileText,
  Loader2,
  MessageSquarePlus,
  Play,
  Plus,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { invokeTauri, isTauriDesktop } from "@/lib/tauri";

export type ScratchpadCellKind = "code" | "note";
export type ScratchpadLang = "javascript" | "powershell" | "python" | "bash";

export interface ScratchpadCell {
  id: string;
  kind: ScratchpadCellKind;
  lang: ScratchpadLang;
  title: string;
  content: string;
  output?: string;
  exitCode?: number;
  running?: boolean;
}

const DEFAULT_CELLS: ScratchpadCell[] = [
  {
    id: "cell_welcome_note",
    kind: "note",
    lang: "javascript",
    title: "Architecture & Task Notes",
    content:
      "# Workspace Scratchpad\nUse this notebook to draft specs, run quick snippets, or send experiments directly to Bitter AI Chat.",
  },
  {
    id: "cell_welcome_code",
    kind: "code",
    lang: "javascript",
    title: "Quick JS Prototype",
    content:
      "const items = ['search_code', 'find_symbol', 'git_inspect', 'run_verification'];\nreturn { count: items.length, ready: true, items };",
  },
];

function storageKeyForWorkspace(workspaceKey: string): string {
  return `bitter:scratchpad:v1:${workspaceKey || "default"}`;
}

function loadCells(workspaceKey: string): ScratchpadCell[] {
  if (typeof window === "undefined") return DEFAULT_CELLS;
  try {
    const raw = window.localStorage.getItem(storageKeyForWorkspace(workspaceKey));
    if (!raw) return DEFAULT_CELLS;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.map((c) => ({ ...c, running: false }));
    }
  } catch {
    // Fallback to defaults
  }
  return DEFAULT_CELLS;
}

function saveCells(workspaceKey: string, cells: ScratchpadCell[]) {
  if (typeof window === "undefined") return;
  try {
    const clean = cells.map((cell) => ({
      id: cell.id,
      kind: cell.kind,
      lang: cell.lang,
      title: cell.title,
      content: cell.content,
      output: cell.output,
      exitCode: cell.exitCode,
    }));
    window.localStorage.setItem(
      storageKeyForWorkspace(workspaceKey),
      JSON.stringify(clean)
    );
  } catch {
    // Ignore quota errors
  }
}

function runInlineJavaScript(code: string): { ok: boolean; output: string } {
  const logs: string[] = [];
  const formatVal = (v: unknown): string => {
    if (typeof v === "string") return v;
    try {
      return JSON.stringify(v, null, 2);
    } catch {
      return String(v);
    }
  };
  const mockConsole = {
    log: (...args: unknown[]) => logs.push(args.map(formatVal).join(" ")),
    warn: (...args: unknown[]) => logs.push(`[warn] ${args.map(formatVal).join(" ")}`),
    error: (...args: unknown[]) => logs.push(`[error] ${args.map(formatVal).join(" ")}`),
  };

  try {
    const fn = new Function("console", code);
    const result = fn(mockConsole);
    if (result !== undefined) {
      logs.push(formatVal(result));
    }
    return {
      ok: true,
      output: logs.length > 0 ? logs.join("\n") : "(executed with no output)",
    };
  } catch (err) {
    return {
      ok: false,
      output: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
    };
  }
}

export function ScratchpadPanel({
  workspaceKey,
  workspaceId,
  localCwd,
  isDesktop,
  onSendCellToChat,
}: {
  workspaceKey: string;
  workspaceId?: string;
  localCwd?: string;
  isDesktop?: boolean;
  onSendCellToChat?: (ctx: {
    path: string;
    startLine: number;
    endLine: number;
    code: string;
  }) => void;
}) {
  const [cells, setCells] = React.useState<ScratchpadCell[]>(() =>
    loadCells(workspaceKey)
  );

  React.useEffect(() => {
    setCells(loadCells(workspaceKey));
  }, [workspaceKey]);

  React.useEffect(() => {
    saveCells(workspaceKey, cells);
  }, [workspaceKey, cells]);

  const addCell = (kind: ScratchpadCellKind) => {
    const next: ScratchpadCell = {
      id: `cell_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind,
      lang: kind === "code" ? (isDesktop ? "powershell" : "javascript") : "javascript",
      title: kind === "code" ? "Code Cell" : "Note Cell",
      content: "",
    };
    setCells((prev) => [...prev, next]);
  };

  const updateCell = (id: string, patch: Partial<ScratchpadCell>) => {
    setCells((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  };

  const deleteCell = (id: string) => {
    setCells((prev) => prev.filter((c) => c.id !== id));
  };

  const moveCell = (idx: number, dir: -1 | 1) => {
    setCells((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const runCell = async (cell: ScratchpadCell) => {
    if (!cell.content.trim()) return;
    if (cell.lang === "javascript" && !isDesktop) {
      const res = runInlineJavaScript(cell.content);
      updateCell(cell.id, { output: res.output, exitCode: res.ok ? 0 : 1 });
      return;
    }

    if (cell.lang === "javascript") {
      // Fast local JS eval directly in renderer without spawning a process
      const res = runInlineJavaScript(cell.content);
      updateCell(cell.id, { output: res.output, exitCode: res.ok ? 0 : 1 });
      return;
    }

    // Shell / Python cells run safely through Bitter AI's local runner
    updateCell(cell.id, { running: true, output: undefined });
    try {
      let command = cell.content.trim();
      if (cell.lang === "python") {
        const encoded = btoa(unescape(encodeURIComponent(cell.content)));
        command = `python -c "import base64; exec(base64.b64decode('${encoded}').decode('utf-8'))"`;
      } else if (cell.lang === "bash") {
        command = `bash -lc "${cell.content.replace(/"/g, '\\"')}"`;
      }

      if (isDesktop && isTauriDesktop()) {
        const localRes = await invokeTauri<{
          output: string;
          exitCode: number;
          cwd: string;
        }>("run_local_command", { command, cwd: localCwd || "" });
        updateCell(cell.id, {
          running: false,
          output: localRes.output || "(no output)",
          exitCode: typeof localRes.exitCode === "number" ? localRes.exitCode : 0,
        });
        return;
      }

      if (!workspaceId) {
        updateCell(cell.id, {
          running: false,
          output: "No active workspace selected for terminal execution.",
          exitCode: 1,
        });
        return;
      }

      const res = await fetch("/api/terminal/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          command,
        }),
      });
      const data = (await res.json()) as {
        output?: string;
        error?: string;
        exitCode?: number;
      };
      updateCell(cell.id, {
        running: false,
        output: data.output || data.error || (res.ok ? "(no output)" : `HTTP ${res.status}`),
        exitCode: typeof data.exitCode === "number" ? data.exitCode : res.ok ? 0 : 1,
      });
    } catch (err) {
      updateCell(cell.id, {
        running: false,
        output: err instanceof Error ? err.message : "Failed to run cell",
        exitCode: 1,
      });
    }
  };

  const exportMarkdown = () => {
    const md = cells
      .map((c) => {
        if (c.kind === "note") {
          return `## ${c.title}\n\n${c.content}`;
        }
        const outBlock = c.output
          ? `\n\n**Output (exit ${c.exitCode ?? 0}):**\n\`\`\`text\n${c.output}\n\`\`\``
          : "";
        return `## ${c.title}\n\n\`\`\`${c.lang}\n${c.content}\n\`\`\`${outBlock}`;
      })
      .join("\n\n---\n\n");

    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `bitter-scratchpad-${Date.now()}.md`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("Exported notebook as Markdown");
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => addCell("code")}
            className="gap-1"
          >
            <Code2 className="size-3.5" />
            <span>+ Code</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => addCell("note")}
            className="gap-1"
          >
            <FileText className="size-3.5" />
            <span>+ Note</span>
          </Button>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={exportMarkdown}
          className="gap-1 text-muted-foreground hover:text-foreground"
        >
          <Download className="size-3.5" />
          <span>Export .md</span>
        </Button>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-3 p-3">
          {cells.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border py-10 text-center">
              <p className="text-xs text-muted-foreground">Notebook is empty</p>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => addCell("code")}
                className="mt-2.5 gap-1"
              >
                <Plus className="size-3.5" />
                <span>Add your first cell</span>
              </Button>
            </div>
          ) : (
            cells.map((cell, idx) => (
              <div
                key={cell.id}
                className="overflow-hidden rounded-xl border border-border bg-card"
              >
                <div className="flex items-center justify-between gap-2 border-b border-border bg-secondary/30 px-2.5 py-1.5">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="font-mono text-[10px] text-muted-foreground">
                      [{idx + 1}]
                    </span>
                    <input
                      value={cell.title}
                      onChange={(e) => updateCell(cell.id, { title: e.target.value })}
                      className="min-w-0 flex-1 bg-transparent text-xs font-medium text-foreground focus:outline-none"
                      aria-label="Cell title"
                    />
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {cell.kind === "code" && (
                      <>
                        <select
                          value={cell.lang}
                          onChange={(e) =>
                            updateCell(cell.id, {
                              lang: e.target.value as ScratchpadLang,
                            })
                          }
                          className="h-6 rounded border border-border bg-background px-1.5 font-mono text-[10px] text-foreground focus:outline-none"
                        >
                          <option value="javascript">JS</option>
                          <option value="powershell">PowerShell</option>
                          <option value="python">Python</option>
                          <option value="bash">Bash</option>
                        </select>
                        <Button
                          type="button"
                          size="xs"
                          variant="secondary"
                          disabled={cell.running}
                          onClick={() => void runCell(cell)}
                          className="h-6 gap-1 px-2 text-[11px]"
                        >
                          {cell.running ? (
                            <Loader2 className="size-3 animate-spin" />
                          ) : (
                            <Play className="size-3" />
                          )}
                          <span>Run</span>
                        </Button>
                      </>
                    )}

                    {onSendCellToChat && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        title="Send cell to Bitter AI Chat"
                        onClick={() => {
                          const lines = cell.content.split("\n").length;
                          const body = cell.output
                            ? `${cell.content}\n\n// Output:\n${cell.output}`
                            : cell.content;
                          onSendCellToChat({
                            path: `scratchpad/${cell.title.replace(/\s+/g, "-").toLowerCase()}.${cell.kind === "note" ? "md" : cell.lang === "python" ? "py" : cell.lang === "powershell" ? "ps1" : "js"}`,
                            startLine: 1,
                            endLine: lines,
                            code: body.slice(0, 6000),
                          });
                        }}
                      >
                        <MessageSquarePlus className="size-3.5" />
                      </Button>
                    )}

                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={idx === 0}
                      onClick={() => moveCell(idx, -1)}
                      aria-label="Move cell up"
                    >
                      <ArrowUp className="size-3" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={idx === cells.length - 1}
                      onClick={() => moveCell(idx, 1)}
                      aria-label="Move cell down"
                    >
                      <ArrowDown className="size-3" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      onClick={() => deleteCell(cell.id)}
                      aria-label="Delete cell"
                      className="text-muted-foreground hover:text-destructive"
                    >
                      <Trash2 className="size-3" />
                    </Button>
                  </div>
                </div>

                <textarea
                  value={cell.content}
                  onChange={(e) => updateCell(cell.id, { content: e.target.value })}
                  onKeyDown={(e) => {
                    if (
                      cell.kind === "code" &&
                      (e.metaKey || e.ctrlKey) &&
                      e.key === "Enter"
                    ) {
                      e.preventDefault();
                      void runCell(cell);
                    }
                  }}
                  rows={Math.min(12, Math.max(3, cell.content.split("\n").length + 1))}
                  placeholder={
                    cell.kind === "code"
                      ? "Write code snippet... (Ctrl+Enter to run)"
                      : "Write markdown notes, prompt drafts, or architecture specs..."
                  }
                  className={cn(
                    "w-full resize-y bg-transparent p-3 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none",
                    cell.kind === "code" && "font-mono"
                  )}
                />

                {cell.output !== undefined && (
                  <div className="border-t border-border bg-background/70 px-3 py-2">
                    <div className="mb-1 flex items-center justify-between text-[10px] text-muted-foreground">
                      <span>Output</span>
                      <span
                        className={cn(
                          "font-mono",
                          cell.exitCode === 0 ? "text-positive" : "text-destructive"
                        )}
                      >
                        exit {cell.exitCode ?? 0}
                      </span>
                    </div>
                    <pre className="max-h-40 overflow-auto font-mono text-[11px] leading-relaxed text-text-secondary whitespace-pre-wrap">
                      {cell.output}
                    </pre>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
