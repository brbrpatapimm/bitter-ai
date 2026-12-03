"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { useTheme } from "next-themes";
import type { Monaco } from "@monaco-editor/react";
import type * as MonacoTypes from "monaco-editor";
import { Skeleton } from "@/components/ui/skeleton";

const MonacoEditor = dynamic(
  () => import("@monaco-editor/react").then((mod) => mod.default),
  {
    ssr: false,
    loading: () => <Skeleton className="h-full w-full rounded-none" />,
  }
);

const MonacoDiffEditor = dynamic(
  () => import("@monaco-editor/react").then((mod) => mod.DiffEditor),
  {
    ssr: false,
    loading: () => <Skeleton className="h-full w-full rounded-none" />,
  }
);

function registerGraphiteThemes(monaco: Monaco) {
  monaco.editor.defineTheme("bitter-dark", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "comment", foreground: "73737a" },
      { token: "keyword", foreground: "ededed" },
      { token: "string", foreground: "b8b8be" },
      { token: "number", foreground: "d4d4d8" },
    ],
    colors: {
      "editor.background": "#141415",
      "editor.foreground": "#ededed",
      "editor.lineHighlightBackground": "#19191b",
      "editorLineNumber.foreground": "#525258",
      "editorLineNumber.activeForeground": "#a1a1a6",
      "editor.selectionBackground": "#2a2a2e",
      "editorGutter.background": "#141415",
      "diffEditor.insertedTextBackground": "#4cc38a1f",
      "diffEditor.removedTextBackground": "#e5484d1f",
    },
  });

  monaco.editor.defineTheme("bitter-light", {
    base: "vs",
    inherit: true,
    rules: [
      { token: "comment", foreground: "737373" },
      { token: "string", foreground: "525252" },
      { token: "number", foreground: "27272a" },
    ],
    colors: {
      "editor.background": "#fafafa",
      "editor.foreground": "#171717",
      "editor.lineHighlightBackground": "#f4f4f5",
      "editorLineNumber.foreground": "#a1a1aa",
      "editorLineNumber.activeForeground": "#525252",
      "editorGutter.background": "#fafafa",
      "diffEditor.insertedTextBackground": "#16a34a1a",
      "diffEditor.removedTextBackground": "#dc26261a",
    },
  });
}

export interface EditorSelectionContext {
  path: string;
  startLine: number;
  endLine: number;
  code: string;
}

export function inferLanguage(path: string): string {
  const baseName = path.split(/[/\\]/).pop()?.toLowerCase() ?? "";
  if (baseName === "dockerfile" || baseName.startsWith("dockerfile.")) {
    return "dockerfile";
  }
  const ext = baseName.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    ts: "typescript",
    tsx: "typescript",
    mts: "typescript",
    cts: "typescript",
    js: "javascript",
    jsx: "javascript",
    mjs: "javascript",
    cjs: "javascript",
    json: "json",
    jsonc: "json",
    md: "markdown",
    mdx: "markdown",
    css: "css",
    scss: "scss",
    html: "html",
    xml: "xml",
    svg: "xml",
    sql: "sql",
    py: "python",
    rs: "rust",
    go: "go",
    java: "java",
    kt: "kotlin",
    cs: "csharp",
    cpp: "cpp",
    cc: "cpp",
    cxx: "cpp",
    hpp: "cpp",
    h: "c",
    c: "c",
    lua: "lua",
    luau: "lua",
    rb: "ruby",
    php: "php",
    swift: "swift",
    toml: "ini",
    ini: "ini",
    yml: "yaml",
    yaml: "yaml",
    sh: "shell",
    bash: "shell",
    zsh: "shell",
    ps1: "powershell",
    graphql: "graphql",
    gql: "graphql",
    vue: "html",
    svelte: "html",
  };
  return map[ext] || "plaintext";
}

export function CodeEditorPane({
  path,
  value,
  onChange,
  onSave,
  aiAutocompleteEnabled = true,
  onSelectionContextChange,
  onAskAiSelection,
}: {
  path: string;
  value: string;
  onChange: (next: string) => void;
  onSave?: () => void;
  aiAutocompleteEnabled?: boolean;
  onSelectionContextChange?: (ctx: EditorSelectionContext | null) => void;
  onAskAiSelection?: (ctx: EditorSelectionContext) => void;
}) {
  const { resolvedTheme } = useTheme();
  const theme = resolvedTheme === "dark" ? "bitter-dark" : "bitter-light";

  const pathRef = React.useRef(path);
  const aiEnabledRef = React.useRef(aiAutocompleteEnabled);
  const selectionCbRef = React.useRef(onSelectionContextChange);
  const askAiCbRef = React.useRef(onAskAiSelection);
  const disposablesRef = React.useRef<Array<{ dispose: () => void }>>([]);
  const inflightAbortRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => {
    pathRef.current = path;
  }, [path]);

  React.useEffect(() => {
    aiEnabledRef.current = aiAutocompleteEnabled;
  }, [aiAutocompleteEnabled]);

  React.useEffect(() => {
    selectionCbRef.current = onSelectionContextChange;
  }, [onSelectionContextChange]);

  React.useEffect(() => {
    askAiCbRef.current = onAskAiSelection;
  }, [onAskAiSelection]);

  React.useEffect(() => {
    return () => {
      inflightAbortRef.current?.abort();
      for (const d of disposablesRef.current) {
        try {
          d.dispose();
        } catch {
          // Ignore disposal errors
        }
      }
      disposablesRef.current = [];
    };
  }, []);

  const handleMount = React.useCallback(
    (
      editor: Parameters<NonNullable<React.ComponentProps<typeof MonacoEditor>["onMount"]>>[0],
      monaco: Monaco
    ) => {
      // Dispose any prior registrations if Monaco remounts
      for (const d of disposablesRef.current) {
        try {
          d.dispose();
        } catch {
          // Ignore
        }
      }
      disposablesRef.current = [];

      // 1. Track code selection for "Ask Bitter AI" button
      const selDisp = editor.onDidChangeCursorSelection(() => {
        const model = editor.getModel();
        const sel = editor.getSelection();
        if (!model || !sel || sel.isEmpty()) {
          selectionCbRef.current?.(null);
          return;
        }
        const selectedCode = model.getValueInRange(sel);
        if (selectedCode.trim().length < 2) {
          selectionCbRef.current?.(null);
          return;
        }
        selectionCbRef.current?.({
          path: pathRef.current,
          startLine: sel.startLineNumber,
          endLine: sel.endLineNumber,
          code: selectedCode.slice(0, 6000),
        });
      });
      disposablesRef.current.push(selDisp);

      // 2. Ctrl/Cmd + L shortcut: Send selected code (or current line context) to Chat
      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyL, () => {
        const model = editor.getModel();
        if (!model || !askAiCbRef.current) return;
        const sel = editor.getSelection();
        if (sel && !sel.isEmpty()) {
          const code = model.getValueInRange(sel);
          if (code.trim()) {
            askAiCbRef.current({
              path: pathRef.current,
              startLine: sel.startLineNumber,
              endLine: sel.endLineNumber,
              code: code.slice(0, 6000),
            });
            return;
          }
        }
        const pos = editor.getPosition();
        const line = pos?.lineNumber ?? 1;
        const startLine = Math.max(1, line - 4);
        const endLine = Math.min(model.getLineCount(), line + 6);
        const snippet = model.getValueInRange(
          new monaco.Range(startLine, 1, endLine, model.getLineMaxColumn(endLine))
        );
        if (snippet.trim()) {
          askAiCbRef.current({
            path: pathRef.current,
            startLine,
            endLine,
            code: snippet.slice(0, 6000),
          });
        }
      });

      // 3. Inline AI Tab Autocomplete Provider (Cursor Tab-style)
      const inlineDisp = monaco.languages.registerInlineCompletionsProvider(
        { pattern: "**" },
        {
          provideInlineCompletions: async (
            model: MonacoTypes.editor.ITextModel,
            position: MonacoTypes.Position,
            _context: MonacoTypes.languages.InlineCompletionContext,
            token: MonacoTypes.CancellationToken
          ) => {
            if (!aiEnabledRef.current || token.isCancellationRequested) {
              return { items: [] };
            }
            const linePrefix = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
            if (linePrefix.trim().length < 2) {
              return { items: [] };
            }

            // Debounce 450ms so we don't fire on every keystroke
            await new Promise<void>((resolve) => {
              const timer = window.setTimeout(resolve, 450);
              token.onCancellationRequested(() => {
                window.clearTimeout(timer);
                resolve();
              });
            });

            if (!aiEnabledRef.current || token.isCancellationRequested) {
              return { items: [] };
            }

            const fullBefore = model.getValueInRange(
              new monaco.Range(1, 1, position.lineNumber, position.column)
            );
            const lastLine = model.getLineCount();
            const fullAfter = model.getValueInRange(
              new monaco.Range(
                position.lineNumber,
                position.column,
                lastLine,
                model.getLineMaxColumn(lastLine)
              )
            );

            const prefix = fullBefore.slice(-3500);
            const suffix = fullAfter.slice(0, 1200);

            inflightAbortRef.current?.abort();
            const controller = new AbortController();
            inflightAbortRef.current = controller;
            token.onCancellationRequested(() => controller.abort());

            try {
              const res = await fetch("/api/complete", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                signal: controller.signal,
                body: JSON.stringify({
                  path: pathRef.current,
                  language: inferLanguage(pathRef.current),
                  prefix,
                  suffix,
                }),
              });
              if (!res.ok || token.isCancellationRequested) {
                return { items: [] };
              }
              const data = (await res.json()) as { completion?: string };
              const completion = typeof data.completion === "string" ? data.completion : "";
              if (!completion || !completion.trim() || token.isCancellationRequested) {
                return { items: [] };
              }
              return {
                items: [
                  {
                    insertText: completion,
                    range: new monaco.Range(
                      position.lineNumber,
                      position.column,
                      position.lineNumber,
                      position.column
                    ),
                  },
                ],
              };
            } catch {
              return { items: [] };
            }
          },
          disposeInlineCompletions: () => {},
        }
      );
      disposablesRef.current.push(inlineDisp);
    },
    []
  );

  return (
    <div
      className="h-full w-full"
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          onSave?.();
        }
      }}
    >
      <MonacoEditor
        height="100%"
        language={inferLanguage(path)}
        value={value}
        theme={theme}
        beforeMount={registerGraphiteThemes}
        onMount={handleMount}
        onChange={(v) => onChange(v ?? "")}
        options={{
          minimap: { enabled: false },
          fontSize: 13,
          lineHeight: 20,
          fontFamily: "var(--font-jetbrains-mono), monospace",
          lineNumbersMinChars: 3,
          scrollBeyondLastLine: false,
          renderLineHighlight: "line",
          padding: { top: 12, bottom: 12 },
          automaticLayout: true,
          inlineSuggest: { enabled: aiAutocompleteEnabled },
        }}
      />
    </div>
  );
}

export function DiffEditorPane({
  path,
  original,
  modified,
}: {
  path: string;
  original: string;
  modified: string;
}) {
  const { resolvedTheme } = useTheme();
  const theme = resolvedTheme === "dark" ? "bitter-dark" : "bitter-light";

  return (
    <div className="h-full w-full">
      <MonacoDiffEditor
        height="100%"
        language={inferLanguage(path)}
        original={original}
        modified={modified}
        theme={theme}
        beforeMount={registerGraphiteThemes}
        options={{
          readOnly: true,
          renderSideBySide: false,
          minimap: { enabled: false },
          fontSize: 12,
          lineHeight: 19,
          fontFamily: "var(--font-jetbrains-mono), monospace",
          scrollBeyondLastLine: false,
          padding: { top: 12, bottom: 12 },
          automaticLayout: true,
        }}
      />
    </div>
  );
}
