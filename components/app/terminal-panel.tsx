"use client";

import * as React from "react";
import { useTheme } from "next-themes";
import { Eraser, Loader2, Terminal as TerminalIcon } from "lucide-react";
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

function getPromptLabel(isDesktop: boolean, terminalMode: "local" | "cloud", localCwd: string): string {
  if (isDesktop && terminalMode === "local") {
    const parts = (localCwd || "workspace").split(/[\\/]/).filter(Boolean);
    const folder = parts[parts.length - 1] || "workspace";
    return `\x1b[90mPS\x1b[0m \x1b[32m${folder}\x1b[0m\x1b[90m>\x1b[0m `;
  }
  return `\x1b[32m$\x1b[0m `;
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

  const inputBufferRef = React.useRef("");
  const cursorPosRef = React.useRef(0);
  const historyIdxRef = React.useRef(-1);
  const runningRef = React.useRef(running);
  const entriesRef = React.useRef(entries);
  const localCwdRef = React.useRef(localCwd);
  const onRunCommandRef = React.useRef(onRunCommand);
  const onClearRef = React.useRef(onClear);
  const awaitingInlineOutputRef = React.useRef(false);

  runningRef.current = running;
  entriesRef.current = entries;
  localCwdRef.current = localCwd;
  onRunCommandRef.current = onRunCommand;
  onClearRef.current = onClear;

  const writePrompt = React.useCallback(
    (term: import("@xterm/xterm").Terminal) => {
      const prompt = getPromptLabel(isDesktop, terminalMode, localCwdRef.current);
      term.write(prompt);
    },
    [isDesktop, terminalMode]
  );

  const redrawLine = React.useCallback(
    (term: import("@xterm/xterm").Terminal) => {
      const prompt = getPromptLabel(isDesktop, terminalMode, localCwdRef.current);
      const buf = inputBufferRef.current;
      const pos = cursorPosRef.current;
      term.write(`\r\x1b[2K${prompt}${buf}`);
      const back = buf.length - pos;
      if (back > 0) {
        term.write(`\x1b[${back}D`);
      }
    },
    [isDesktop, terminalMode]
  );

  React.useEffect(() => {
    let disposed = false;
    let dataDisposable: { dispose(): void } | null = null;

    async function init() {
      if (!containerRef.current) return;
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import("@xterm/xterm"),
        import("@xterm/addon-fit"),
      ]);
      if (disposed || !containerRef.current) return;

      const isDark = resolvedTheme !== "light";
      const term = new Terminal({
        cursorBlink: true,
        cursorStyle: "bar",
        cursorWidth: 2,
        convertEol: true,
        fontSize: 12.5,
        lineHeight: 1.5,
        scrollback: 2000,
        fontFamily: "var(--font-jetbrains-mono), Consolas, monospace",
        theme: isDark
          ? {
              background: "#121315",
              foreground: "#e4e4e7",
              cursor: "#e4e4e7",
              selectionBackground: "rgba(255,255,255,0.14)",
              black: "#18181b",
              red: "#f87171",
              green: "#4ade80",
              yellow: "#facc15",
              blue: "#60a5fa",
              magenta: "#c084fc",
              cyan: "#22d3ee",
              white: "#e4e4e7",
              brightBlack: "#71717a",
            }
          : {
              background: "#f8f8f9",
              foreground: "#18181b",
              cursor: "#18181b",
              selectionBackground: "rgba(0,0,0,0.12)",
              brightBlack: "#71717a",
            },
      });
      const fitAddon = new FitAddon();
      term.loadAddon(fitAddon);
      term.open(containerRef.current);
      fitAddon.fit();

      const headerLine =
        isDesktop && terminalMode === "local"
          ? `${localCwdRef.current || "Downloads"}`
          : "Sandbox workspace · type commands directly";
      term.writeln(`\x1b[90m${headerLine}\x1b[0m`);

      termRef.current = term;
      fitRef.current = fitAddon;

      for (const entry of entriesRef.current) {
        if (!printedIdsRef.current.has(entry.id)) {
          printedIdsRef.current.add(entry.id);
          term.writeln(`${getPromptLabel(isDesktop, terminalMode, localCwdRef.current)}${entry.command}`);
          if (entry.output) term.writeln(entry.output);
          if (entry.exitCode !== 0) {
            term.writeln(`\x1b[31m[exit ${entry.exitCode}]\x1b[0m`);
          }
        }
      }

      inputBufferRef.current = "";
      cursorPosRef.current = 0;
      historyIdxRef.current = -1;
      writePrompt(term);
      term.focus();

      dataDisposable = term.onData((data) => {
        if (runningRef.current) {
          if (data === "\x03") {
            term.write("^C\r\n");
          }
          return;
        }

        // Ctrl+C -> cancel current line cleanly
        if (data === "\x03") {
          term.write("^C\r\n");
          inputBufferRef.current = "";
          cursorPosRef.current = 0;
          historyIdxRef.current = -1;
          writePrompt(term);
          return;
        }

        // Ctrl+L -> clear screen
        if (data === "\x0c") {
          term.clear();
          inputBufferRef.current = "";
          cursorPosRef.current = 0;
          writePrompt(term);
          return;
        }

        // Enter -> execute command
        if (data === "\r" || data === "\n") {
          const cmd = inputBufferRef.current.trim();
          term.write("\r\n");
          inputBufferRef.current = "";
          cursorPosRef.current = 0;
          historyIdxRef.current = -1;

          if (!cmd) {
            writePrompt(term);
            return;
          }

          if (cmd === "clear" || cmd === "cls") {
            term.clear();
            onClearRef.current?.();
            writePrompt(term);
            return;
          }

          awaitingInlineOutputRef.current = true;
          void onRunCommandRef.current(cmd).catch(() => {
            awaitingInlineOutputRef.current = false;
            writePrompt(term);
          });
          return;
        }

        // Backspace
        if (data === "\x7f" || data === "\b") {
          if (cursorPosRef.current > 0) {
            const buf = inputBufferRef.current;
            const pos = cursorPosRef.current;
            inputBufferRef.current = buf.slice(0, pos - 1) + buf.slice(pos);
            cursorPosRef.current = pos - 1;
            redrawLine(term);
          }
          return;
        }

        // Delete key
        if (data === "\x1b[3~") {
          const buf = inputBufferRef.current;
          const pos = cursorPosRef.current;
          if (pos < buf.length) {
            inputBufferRef.current = buf.slice(0, pos) + buf.slice(pos + 1);
            redrawLine(term);
          }
          return;
        }

        // Arrow Up (history previous)
        if (data === "\x1b[A") {
          const history = entriesRef.current.map((e) => e.command);
          if (history.length === 0) return;
          const nextIdx =
            historyIdxRef.current < 0
              ? history.length - 1
              : Math.max(0, historyIdxRef.current - 1);
          historyIdxRef.current = nextIdx;
          inputBufferRef.current = history[nextIdx] ?? "";
          cursorPosRef.current = inputBufferRef.current.length;
          redrawLine(term);
          return;
        }

        // Arrow Down (history next)
        if (data === "\x1b[B") {
          const history = entriesRef.current.map((e) => e.command);
          if (historyIdxRef.current < 0) return;
          const nextIdx = historyIdxRef.current + 1;
          if (nextIdx >= history.length) {
            historyIdxRef.current = -1;
            inputBufferRef.current = "";
          } else {
            historyIdxRef.current = nextIdx;
            inputBufferRef.current = history[nextIdx] ?? "";
          }
          cursorPosRef.current = inputBufferRef.current.length;
          redrawLine(term);
          return;
        }

        // Arrow Left / Right / Home / End
        if (data === "\x1b[D") {
          if (cursorPosRef.current > 0) {
            cursorPosRef.current -= 1;
            term.write("\x1b[D");
          }
          return;
        }
        if (data === "\x1b[C") {
          if (cursorPosRef.current < inputBufferRef.current.length) {
            cursorPosRef.current += 1;
            term.write("\x1b[C");
          }
          return;
        }
        if (data === "\x1b[H" || data === "\x01") {
          cursorPosRef.current = 0;
          redrawLine(term);
          return;
        }
        if (data === "\x1b[F" || data === "\x05") {
          cursorPosRef.current = inputBufferRef.current.length;
          redrawLine(term);
          return;
        }

        // Ignore other escape sequences
        if (data.startsWith("\x1b")) return;

        // Printable input or pasted text
        const clean = data.replace(/\r?\n/g, " ");
        if (!clean || clean.charCodeAt(0) < 0x20) return;
        const buf = inputBufferRef.current;
        const pos = cursorPosRef.current;
        inputBufferRef.current = buf.slice(0, pos) + clean + buf.slice(pos);
        cursorPosRef.current = pos + clean.length;
        if (pos === buf.length) {
          term.write(clean);
        } else {
          redrawLine(term);
        }
      });
    }

    void init();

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
      dataDisposable?.dispose();
      window.removeEventListener("resize", onResize);
      resizeObserver?.disconnect();
      termRef.current?.dispose();
      termRef.current = null;
      printedIds.clear();
    };
  }, [resolvedTheme, isDesktop, terminalMode, writePrompt, redrawLine]);

  React.useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    if (entries.length === 0 && printedIdsRef.current.size > 0) {
      term.clear();
      printedIdsRef.current.clear();
      inputBufferRef.current = "";
      cursorPosRef.current = 0;
      writePrompt(term);
      return;
    }

    let appended = false;
    for (const entry of entries) {
      if (!printedIdsRef.current.has(entry.id)) {
        printedIdsRef.current.add(entry.id);
        appended = true;
        if (!awaitingInlineOutputRef.current) {
          term.write(`\r\x1b[2K${getPromptLabel(isDesktop, terminalMode, localCwdRef.current)}${entry.command}\r\n`);
        }
        awaitingInlineOutputRef.current = false;
        if (entry.output) term.writeln(entry.output);
        if (entry.exitCode !== 0) {
          term.writeln(`\x1b[31m[exit ${entry.exitCode}]\x1b[0m`);
        }
      }
    }

    if (appended) {
      inputBufferRef.current = "";
      cursorPosRef.current = 0;
      writePrompt(term);
      fitRef.current?.fit();
      term.focus();
    }
  }, [entries, isDesktop, terminalMode, writePrompt]);

  const shellLabel = isDesktop && terminalMode === "local" ? "powershell" : "sandbox";

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-[#f8f9fb]/75 dark:bg-[#121315]/85"
      onClick={() => termRef.current?.focus()}
    >
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-foreground/[0.06] px-3.5 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="font-mono text-[11px] text-foreground">{shellLabel}</span>
          <span className="text-muted-foreground/40">·</span>
          <span
            className="truncate font-mono text-[11px] text-muted-foreground"
            title={localCwd}
          >
            {isDesktop && terminalMode === "local"
              ? localCwd || "Downloads"
              : "Sandbox"}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {running && (
            <span className="inline-flex items-center gap-1 font-mono text-[10.5px] text-muted-foreground">
              <Loader2 className="size-3 animate-spin" />
              <span>Running</span>
            </span>
          )}
          {onClear && (
            <button
              type="button"
              aria-label="Clear terminal"
              title="Clear terminal (Ctrl+L)"
              onClick={(e) => {
                e.stopPropagation();
                onClear();
                termRef.current?.clear();
                inputBufferRef.current = "";
                cursorPosRef.current = 0;
                if (termRef.current) {
                  writePrompt(termRef.current);
                  termRef.current.focus();
                }
              }}
              className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none"
            >
              <Eraser className="size-3.5" />
            </button>
          )}
        </div>
      </div>

      <div
        ref={containerRef}
        data-testid="interactive-terminal"
        className="min-h-0 flex-1 cursor-text overflow-hidden px-3 py-2.5"
      />
    </div>
  );
}
