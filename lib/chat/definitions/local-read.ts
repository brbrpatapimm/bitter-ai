import type OpenAI from "openai";

export function buildLocalReadTools(localCwd: string): OpenAI.Chat.Completions.ChatCompletionTool[] {
  return [
    {
      type: "function",
      function: {
        name: "list_files",
        description: `List files and folders on the user's local Windows computer. Defaults to current directory (${localCwd}). Pass a path like 'C:\\Users\\Administrator\\Downloads', 'Desktop', or 'Documents' to browse any local folder.`,
        parameters: {
          type: "object",
          properties: {
            path: {
              type: "string",
              description:
                "Optional local folder path (e.g. 'Downloads', 'Desktop', 'C:\\Users\\Administrator\\Downloads', or '.')",
            },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "read_file",
        description: `Read a local file with 1-based hash-anchored line prefixes (\`42#a9f: ...\`, relative to ${localCwd} or absolute Windows path). Use the \`line#hash\` anchors directly in \`edit_file\` (\`start_anchor\`/\`end_anchor\`/\`insert_after\`) for fast, token-efficient edits.`,
        parameters: {
          type: "object",
          properties: {
            path: {
              type: "string",
              description: "Local file path (relative or absolute Windows path)",
            },
            start_line: {
              type: "number",
              description: "Optional 1-based start line",
            },
            end_line: {
              type: "number",
              description: "Optional 1-based end line",
            },
          },
          required: ["path"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "search_code",
        description: `Fast ripgrep-style search across all code files in ${localCwd} (skips node_modules/.git/.next/target). Returns exact file:line matches across TypeScript, JS, Python, Rust, Go, Luau, HTML, CSS, SQL, etc.`,
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "Text or regex pattern to search for" },
            path: { type: "string", description: "Optional subfolder or file path to narrow search" },
            extension: { type: "string", description: "Optional file extension filter (e.g. 'ts', 'tsx', 'py', 'rs', 'luau')" },
            regex: { type: "boolean", description: "Set true to treat query as a regular expression" },
          },
          required: ["query"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "find_symbol",
        description:
          "Find where a function, class, interface, type, struct, or variable is defined AND list all callers/references across the workspace (TS/JS, Python, Rust, Go, Java, C#, Luau).",
        parameters: {
          type: "object",
          properties: {
            symbol: { type: "string", description: "Exact symbol name (e.g. 'resolveModelChain', 'PurchaseItem')" },
            path: { type: "string", description: "Optional subfolder path" },
          },
          required: ["symbol"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "repo_map",
        description:
          "Build/query the incremental SQLite AST symbol index (scales to 15,000+ file monorepos) and return a compact token-budgeted Repo Map of module clusters, highest-centrality files, and exported symbols with exact line spans. ALWAYS call this first when orienting in an unfamiliar or large repository.",
        parameters: {
          type: "object",
          properties: {
            focus_query: {
              type: "string",
              description: "Optional keywords/symbol names to rank relevant files to the top via FTS5",
            },
            subpath: {
              type: "string",
              description: "Optional subfolder prefix to narrow the map (e.g. 'packages/core')",
            },
            max_tokens: {
              type: "number",
              description: "Approximate output token budget (300-3000, default 1100)",
            },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "find_callers",
        description:
          "Query the persistent SQLite AST symbol graph in milliseconds to locate exact definitions (`file:Lstart-Lend`), every call site grouped by enclosing `caller_symbol`, and reverse file importers across giant repositories.",
        parameters: {
          type: "object",
          properties: {
            symbol: {
              type: "string",
              description: "Symbol or qualified name (e.g. 'parseTscDiagnostics' or 'OrderBook.match')",
            },
            file_hint: {
              type: "string",
              description: "Optional partial file path to prioritize when multiple symbols share the same name",
            },
            limit: {
              type: "number",
              description: "Maximum caller sites to return (1-100, default 40)",
            },
          },
          required: ["symbol"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "read_symbol",
        description:
          "Read ONLY the exact source code span of a specific function, class, method, or interface from the SQLite AST symbol index — formatted with `line#hash:` anchors ready for immediate hash-anchored `edit_file`. Saves huge context on large files.",
        parameters: {
          type: "object",
          properties: {
            symbol: {
              type: "string",
              description: "Exact symbol or `Class.method` name to read",
            },
            file_hint: {
              type: "string",
              description: "Optional partial file path to disambiguate identically named symbols",
            },
            max_lines: {
              type: "number",
              description: "Optional max lines cap (20-600, default 240)",
            },
          },
          required: ["symbol"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "lsp_query",
        description:
          "Compiler-grade persistent LSP query (in-process TypeScript LanguageService <30ms + stdio pyright/rust-analyzer/gopls with AST fallback). Use for exact type-resolved Go-to-Definition, Find All References, Hover type signature, or cross-file caller breakage diagnostics.",
        parameters: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: ["definition", "references", "hover", "diagnostics"],
              description: "LSP query action to run",
            },
            path: {
              type: "string",
              description: "Relative or absolute path to the source file",
            },
            line: {
              type: "number",
              description: "Optional 1-based line number",
            },
            column: {
              type: "number",
              description: "Optional 1-based column number",
            },
            symbol: {
              type: "string",
              description: "Optional symbol name (auto-locates exact offset on line or in file without column guesswork)",
            },
          },
          required: ["action", "path"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "semantic_code_search",
        description:
          "Hybrid Semantic Vector + SQLite FTS5 BM25 + AST chunk search (RRF fused). Use when searching by concept or behavior (English or Indonesian, e.g. 'checkout payment race condition' or 'kebocoran token') without knowing exact file or function names. Returns ranked functions with `line#hash:` snippets.",
        parameters: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description: "Conceptual or natural-language code search query",
            },
            subpath: {
              type: "string",
              description: "Optional subdirectory prefix to scope search (e.g. 'packages/billing' or 'src/')",
            },
            limit: {
              type: "number",
              description: "Maximum matches to return (1-20, default 8)",
            },
          },
          required: ["query"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "get_dependency_graph",
        description:
          "Generate an import/export dependency graph across workspace files showing top hub modules, what a file imports, who imports it, and circular dependencies.",
        parameters: {
          type: "object",
          properties: {
            focus_file: { type: "string", description: "Optional relative file path to inspect its direct imports & reverse importers" },
          },
        },
      },
    },
  ];
}
