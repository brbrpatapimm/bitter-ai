"use client";

import * as React from "react";
import { useTheme } from "next-themes";
import { Eraser, Loader2, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import "@xterm/xterm/css/xterm.css";

export interface TerminalEntry {
  id: string;
  command: string;
  output: string;
  exitCode: number;
}

interface TerminalPanelProps {
  entries: TerminalEntry[];
  onRunCommand: (command: string) => Promise<void>;
  onClear?: () => void;
  running: boolean;
  isDesktop?: boolean;
  terminalMode?: "local" | "cloud";
  localCwd?: string;
}

export function TerminalPanel({
  entries,
  onRunCommand,
  onClear,
  running,
  isDesktop = false,
  terminalMode = "local",
  localCwd = "",
}: TerminalPanelProps) {
  const { resolvedTheme } = useTheme();
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const termRef = React.useRef<import("@xterm/xterm").Terminal | null>(null);
  const fitRef = React.useRef<import("@xterm/addon-fit").FitAddon | null>(null);
  const printedIdsRef = React.useRef<Set<string>>(new Set());
  const [command, setCommand] = React.useState("");
  const [historyIdx, setHistoryIdx] = React.useState(-1);

  const commandHistory = React.useMemo(
    () => entries.map((e) => e.command),
    [entries]
  );

  React.useEffect(() => {
    let disposed = false;

    async function init() {
      if (!containerRef.current) return;
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import("@xterm/xterm"),
        import("@xterm/addon-fit"),
      ]);
      if (disposed || !containerRef.current) return;

      const isDark = resolvedTheme === "dark";
      const term = new Terminal({
        cursorBlink: false,
        convertEol: true,
        fontSize: 12,
        lineHeight: 1.45,
        fontFamily: "var(--font-jetbrains-mono), monospace",
        theme: isDark
          ? {
              background: "#141415",
              foreground: "#ededed",
              cursor: "#ededed",
              selectionBackground: "#2a2a2e",
            }
          : {
              background: "#fafafa",
              foreground: "#171717",
              cursor: "#171717",
              selectionBackground: "#e4e4e7",
            },
      });
      const fitAddon = new FitAddon();
      term.loadAddon(fitAddon);
      term.open(containerRef.current);
      fitAddon.fit();

      const banner =
        isDesktop && terminalMode === "local"
          ? `Bitter Local PowerShell · ${localCwd || "Downloads"}`
          : "Bitter Terminal · type help for available commands";
      term.writeln(`\x1b[90m${banner}\x1b[0m`);

      termRef.current = term;
      fitRef.current = fitAddon;

      for (const entry of entries) {
        if (!printedIdsRef.current.has(entry.id)) {
          printedIdsRef.current.add(entry.id);
          term.writeln(`\r\n\x1b[1m$\x1b[0m ${entry.command}`);
          if (entry.output) term.writeln(entry.output);
          if (entry.exitCode !== 0) {
            term.writeln(`\x1b[31m[exit ${entry.exitCode}]\x1b[0m`);
          }
        }
      }
    }

    init();

    const onResize = () => fitRef.current?.fit();
    window.addEventListener("resize", onResize);
    const resizeObserver =
      typeof ResizeObserver !== "undefined" && containerRef.current
        ? new ResizeObserver(() => fitRef.current?.fit())
        : null;
    if (resizeObserver && containerRef.current) {
      resizeObserver.observe(containerRef.current);
    }

    const printedIds = printedIdsRef.current;

    return () => {
      disposed = true;
      window.removeEventListener("resize", onResize);
      resizeObserver?.disconnect();
      termRef.current?.dispose();
      termRef.current = null;
      printedIds.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolvedTheme, isDesktop, terminalMode]);

  React.useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    if (entries.length === 0 && printedIdsRef.current.size > 0) {
      term.clear();
      printedIdsRef.current.clear();
      return;
    }
    for (const entry of entries) {
      if (!printedIdsRef.current.has(entry.id)) {
        printedIdsRef.current.add(entry.id);
        term.writeln(`\r\n\x1b[1m$\x1b[0m ${entry.command}`);
        if (entry.output) term.writeln(entry.output);
        if (entry.exitCode !== 0) {
          term.writeln(`\x1b[31m[exit ${entry.exitCode}]\x1b[0m`);
        }
      }
    }
    fitRef.current?.fit();
  }, [entries]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cmd = command.trim();
    if (!cmd || running) return;
    setCommand("");
    setHistoryIdx(-1);
    await onRunCommand(cmd);
  };

  return (
    <div className="flex h-full flex-col bg-background">
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border bg-sidebar/40 px-3 text-xs">
        <span
          className="truncate font-mono text-[11px] text-muted-foreground"
          title={localCwd}
        >
          {isDesktop && terminalMode === "local"
            ? localCwd || "Downloads"
            : "Sandbox workspace"}
        </span>

        <div className="flex shrink-0 items-center gap-1.5">
          {entries.length > 0 && onClear && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Clear terminal"
              title="Clear terminal"
              onClick={onClear}
            >
              <Eraser className="size-3.5" />
            </Button>
          )}
        </div>
      </div>

      <div ref={containerRef} className="min-h-0 flex-1 overflow-hidden p-2.5" />

      <form
        onSubmit={handleSubmit}
        className="flex items-center gap-2 border-t border-border bg-card px-3 py-2"
      >
        <span className="font-mono text-xs text-espresso">$</span>
        <input
          data-bare-focus="true"
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowUp" && commandHistory.length > 0) {
              e.preventDefault();
              const nextIdx =
                historyIdx < 0
                  ? commandHistory.length - 1
                  : Math.max(0, historyIdx - 1);
              setHistoryIdx(nextIdx);
              setCommand(commandHistory[nextIdx] ?? "");
            } else if (e.key === "ArrowDown" && historyIdx >= 0) {
              e.preventDefault();
              const nextIdx = historyIdx + 1;
              if (nextIdx >= commandHistory.length) {
                setHistoryIdx(-1);
                setCommand("");
              } else {
                setHistoryIdx(nextIdx);
                setCommand(commandHistory[nextIdx] ?? "");
              }
            }
          }}
          placeholder={
            isDesktop && terminalMode === "local"
              ? "cd C:\\..., dir, git status, node -v"
              : "ls, cat README.md, node src/index.js"
          }
          disabled={running}
          className="h-7 flex-1 bg-transparent font-mono text-xs text-foreground placeholder:text-muted-foreground disabled:opacity-50"
        />
        <Button
          type="submit"
          size="icon-sm"
          variant="secondary"
          disabled={running || !command.trim()}
          aria-label="Run command"
        >
          {running ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Play className="size-3.5" />
          )}
        </Button>
      </form>
    </div>
  );
}
