import "server-only";
import type OpenAI from "openai";

type ToolDef = OpenAI.Chat.Completions.ChatCompletionTool;

function fnTool(name: string, description: string, properties: Record<string, unknown>, required?: string[]): ToolDef {
  return {
    type: "function",
    function: {
      name,
      description,
      parameters: { type: "object", properties, ...(required ? { required } : {}) },
    },
  };
}

const LOCAL_FS_READ_TOOLS: ToolDef[] = [
  fnTool(
    "repo_map",
    "Query the incremental SQLite AST symbol index (scales to 15k files) for a compact Repo Map of top modules, central files, and exported symbol spans.",
    {
      focus_query: { type: "string", description: "Optional keywords/symbol names to rank to top" },
      subpath: { type: "string", description: "Optional subfolder prefix" },
      max_tokens: { type: "number", description: "Optional token budget (default 900)" },
    }
  ),
  fnTool(
    "find_callers",
    "Query SQLite AST symbol graph for exact symbol definitions, caller sites grouped by enclosing function, and importing files.",
    {
      symbol: { type: "string", description: "Symbol or Class.method name" },
      file_hint: { type: "string", description: "Optional partial file path" },
    },
    ["symbol"]
  ),
  fnTool(
    "read_symbol",
    "Read ONLY the exact line span of a function/class/method with `line#hash:` anchors ready for hash-anchored `edit_file`.",
    {
      symbol: { type: "string", description: "Exact symbol or Class.method name" },
      file_hint: { type: "string", description: "Optional partial file path" },
    },
    ["symbol"]
  ),
  fnTool(
    "lsp_query",
    "Compiler-grade persistent LSP query (TypeScript LanguageService <30ms + stdio LSP) for definition, references, hover type signature, or cross-file diagnostics.",
    {
      action: { type: "string", enum: ["definition", "references", "hover", "diagnostics"] },
      path: { type: "string", description: "File path" },
      line: { type: "number", description: "Optional 1-based line" },
      column: { type: "number", description: "Optional 1-based column" },
      symbol: { type: "string", description: "Optional symbol name" },
    },
    ["action", "path"]
  ),
  fnTool(
    "semantic_code_search",
    "Hybrid Semantic Vector + BM25 + AST chunk search (RRF) for conceptual queries without knowing exact symbol names.",
    {
      query: { type: "string", description: "Conceptual or natural-language search query" },
      subpath: { type: "string", description: "Optional subdirectory prefix" },
      limit: { type: "number", description: "Optional max results (default 8)" },
    },
    ["query"]
  ),
  fnTool(
    "search_code",
    "Fast ripgrep-style search across codebase files returning file:line matches.",
    {
      query: { type: "string", description: "Text or regex pattern to search" },
      path: { type: "string", description: "Optional subfolder" },
      extension: { type: "string", description: "Optional extension filter (e.g. ts, tsx, py, rs)" },
    },
    ["query"]
  ),
  fnTool(
    "find_symbol",
    "Find symbol definitions and all callers/references across the codebase.",
    { symbol: { type: "string", description: "Function, class, type, or variable name" } },
    ["symbol"]
  ),
  fnTool(
    "get_dependency_graph",
    "Analyze import/export dependency graph and reverse importers for a file or workspace.",
    { focus_file: { type: "string", description: "Optional relative file path to inspect" } }
  ),
  fnTool(
    "git_inspect",
    "Inspect Git status, diff, staged changes, log, or blame in the workspace.",
    {
      mode: { type: "string", enum: ["status", "diff", "staged", "log", "blame"] },
      target: { type: "string" },
    },
    ["mode"]
  ),
];

const WEB_RESEARCH_TOOLS: ToolDef[] = [
  fnTool(
    "deep_research",
    "Run Bitter Deep Research multi-angle parallel web investigation across live sources and return a numbered evidence pack.",
    {
      topic: { type: "string", description: "Research topic" },
      max_sources: { type: "number", description: "Max unique sources (3-6)" },
    },
    ["topic"]
  ),
  fnTool(
    "web_search",
    "Search the live internet and return titles, URLs, and snippets.",
    {
      query: { type: "string", description: "Search query" },
      max_results: { type: "number", description: "Max results (1-8)" },
    },
    ["query"]
  ),
  fnTool(
    "scrape_url",
    "Scrape a public URL into clean Markdown.",
    { url: { type: "string", description: "Public http/https URL" } },
    ["url"]
  ),
];

const WRITE_TOOLS: ToolDef[] = [
  fnTool(
    "edit_file",
    "Surgically edit a local file via hash-anchored line ranges (`start_anchor`/`end_anchor`/`insert_after` from `read_file`/`read_symbol`), atomic batch `edits`, or exact `target`+`replacement`.",
    {
      path: { type: "string", description: "Local file path" },
      start_anchor: { type: "string", description: "Start anchor e.g. '42#a9f'" },
      end_anchor: { type: "string", description: "Optional end anchor e.g. '58#c1d'" },
      insert_after: { type: "string", description: "Anchor to insert lines after" },
      target: { type: "string", description: "Exact existing text block" },
      replacement: { type: "string", description: "Replacement text block" },
      replace_all: { type: "boolean" },
      edits: {
        type: "array",
        items: {
          type: "object",
          properties: {
            start_anchor: { type: "string" },
            end_anchor: { type: "string" },
            insert_after: { type: "string" },
            target: { type: "string" },
            replacement: { type: "string" },
            replace_all: { type: "boolean" },
          },
        },
      },
    },
    ["path"]
  ),
  fnTool(
    "write_file",
    "Create or overwrite a local file on disk.",
    {
      path: { type: "string", description: "Local file path" },
      content: { type: "string", description: "Full new file content" },
    },
    ["path", "content"]
  ),
  fnTool(
    "run_command",
    "Run a safe shell command in the workspace directory.",
    { command: { type: "string" } },
    ["command"]
  ),
];

export function buildSubagentTools(
  canUseLocalFs: boolean,
  canWrite: boolean,
  canVerify: boolean,
  localCwd: string
): ToolDef[] {
  const tools: ToolDef[] = [
    fnTool(
      "list_files",
      canUseLocalFs ? `List files and folders in ${localCwd} or a given path.` : "List workspace files.",
      { path: { type: "string", description: "Optional folder path" } }
    ),
    fnTool(
      "read_file",
      "Read a file's contents with 1-based hash-anchored line prefixes (`42#a9f: ...`). Use those anchors directly in `edit_file` (`start_anchor`/`end_anchor`/`insert_after`).",
      {
        path: { type: "string", description: "File path to read" },
        start_line: { type: "number", description: "Optional 1-based start line" },
        end_line: { type: "number", description: "Optional 1-based end line" },
      },
      ["path"]
    ),
    ...(canUseLocalFs ? LOCAL_FS_READ_TOOLS : []),
    ...WEB_RESEARCH_TOOLS,
  ];

  if (canUseLocalFs && canVerify) {
    tools.push(
      fnTool("run_verification", "Run the project's typecheck, lint, test, or build verification automatically.", {
        kind: { type: "string", enum: ["auto", "typecheck", "lint", "test", "build"] },
      })
    );
  }
  if (canUseLocalFs && canWrite) {
    tools.push(...WRITE_TOOLS);
  }
  return tools;
}
