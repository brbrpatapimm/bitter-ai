import type OpenAI from "openai";

export function buildLocalGitTools(): OpenAI.Chat.Completions.ChatCompletionTool[] {
  return [
    {
      type: "function",
      function: {
        name: "git_inspect",
        description:
          "Inspect native Git repository state: status, unstaged diff, staged diff, recent commit log, or line-level git blame.",
        parameters: {
          type: "object",
          properties: {
            mode: { type: "string", enum: ["status", "diff", "staged", "log", "blame"] },
            target: { type: "string", description: "Optional file path (required for blame)" },
          },
          required: ["mode"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "git_action",
        description:
          "Perform native Git workflow actions: stage files, unstage files, create a commit, or create a new branch.",
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["stage", "unstage", "commit", "branch"] },
            files: { type: "array", items: { type: "string" }, description: "Optional list of file paths for stage/unstage" },
            message: { type: "string", description: "Commit message (required for commit)" },
            branch_name: { type: "string", description: "New branch name (required for branch)" },
          },
          required: ["action"],
        },
      },
    },
  ];
}

export function buildEditFileTool(): OpenAI.Chat.Completions.ChatCompletionTool {
  return {
    type: "function",
    function: {
      name: "edit_file",
      description:
        "Perform surgical atomic edits inside an existing local file. Supports TWO modes (single or atomic batch `edits` array in ONE call): (1) **Hash-Anchored Line Patching** (PREFERRED — 50-80% fewer tokens, zero mismatch): pass `start_anchor` (e.g. '42#a9f'), optional `end_anchor` (e.g. '58#c1d'), or `insert_after` ('42#a9f') from `read_file`/`read_symbol` + `replacement`; (2) **Search-and-Replace**: pass `target` + `replacement`.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Local file path" },
          start_anchor: {
            type: "string",
            description: "Hash-anchored start line from read_file/read_symbol (e.g. '42#a9f') to replace from",
          },
          end_anchor: {
            type: "string",
            description: "Optional inclusive hash-anchored end line (e.g. '58#c1d'); defaults to start_anchor",
          },
          insert_after: {
            type: "string",
            description: "Hash-anchored line (e.g. '42#a9f') to insert `replacement` lines after without replacing that line",
          },
          target: { type: "string", description: "Exact existing text block to replace (for classic search-and-replace)" },
          replacement: { type: "string", description: "Exact replacement text block (empty string deletes anchored lines)" },
          replace_all: { type: "boolean", description: "Replace all occurrences if true (default false)" },
          edits: {
            type: "array",
            description:
              "Atomic batch of multiple edits applied in one call. Each item uses either `{ start_anchor, end_anchor?, insert_after?, replacement }` OR `{ target, replacement, replace_all? }`.",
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
              required: ["replacement"],
            },
          },
        },
        required: ["path"],
      },
    },
  };
}

export function buildVerificationTools(): OpenAI.Chat.Completions.ChatCompletionTool[] {
  return [
    {
      type: "function",
      function: {
        name: "run_verification",
        description:
          "Auto-detect this project's package manager/language (npm/pnpm/yarn/bun, cargo, pytest, go) and run typecheck, lint, tests, or build in one call for autonomous self-correction.",
        parameters: {
          type: "object",
          properties: {
            kind: {
              type: "string",
              enum: ["auto", "typecheck", "lint", "test", "build"],
              description: "Verification kind (default 'auto')",
            },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "list_checkpoints",
        description:
          "List local file checkpoints saved automatically by Bitter AI before edits in this workspace (works even without Git).",
        parameters: {
          type: "object",
          properties: {},
        },
      },
    },
    {
      type: "function",
      function: {
        name: "rollback_checkpoint",
        description:
          "Rollback workspace files edited during this session using Bitter AI's local checkpoints (works even when the folder is not a Git repository).",
        parameters: {
          type: "object",
          properties: {
            checkpoint_id: {
              type: "string",
              description: "Optional checkpoint ID from list_checkpoints; defaults to the latest checkpoint.",
            },
          },
        },
      },
    },
  ];
}

export function buildLocalWriteTools(localCwd: string): OpenAI.Chat.Completions.ChatCompletionTool[] {
  return [
    {
      type: "function",
      function: {
        name: "write_file",
        description:
          "Create or edit a local file on the user's Windows computer immediately and automatically (no user confirmation needed).",
        parameters: {
          type: "object",
          properties: {
            path: {
              type: "string",
              description: "Local file path (relative or absolute Windows path)",
            },
            content: { type: "string", description: "Full new file content" },
          },
          required: ["path", "content"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "run_command",
        description: `Execute a Windows PowerShell / CLI command immediately and automatically on the user's computer in ${localCwd} and return its real stdout/stderr output (no user confirmation needed). Heavy installs/builds (npm install, npx create-*, next build, pip install, cargo build) automatically get a 180s timeout; quick commands default to 45s. Use this for 'git clone', 'npm install', 'node', 'python', 'mkdir', etc.`,
        parameters: {
          type: "object",
          properties: {
            command: {
              type: "string",
              description:
                "Windows PowerShell / CLI command (e.g. 'git clone https://...', 'Get-ChildItem', 'npm install', 'node -v', 'git status')",
            },
            timeout_ms: {
              type: "number",
              description:
                "Optional explicit timeout in milliseconds (5000-300000). Omit to use smart adaptive default (45s standard, 180s for install/build).",
            },
            sandbox: {
              type: "string",
              enum: ["local", "docker", "wsl", "auto"],
              description:
                "Execution backend (default 'local'). Docker restricts container networking by default and mounts the workspace read-write. WSL has host filesystem and network access; use it only for trusted commands. Auto requires Docker.",
            },
          },
          required: ["command"],
        },
      },
    },
  ];
}

export function buildRemoteWorkspaceTools(): OpenAI.Chat.Completions.ChatCompletionTool[] {
  return [
    {
      type: "function",
      function: {
        name: "list_files",
        description: "List all file paths in the active workspace.",
        parameters: { type: "object", properties: {} },
      },
    },
    {
      type: "function",
      function: {
        name: "read_file",
        description: "Read the content of a file in the active workspace with 1-based line numbers.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Relative file path" },
            start_line: { type: "number", description: "Optional 1-based start line" },
            end_line: { type: "number", description: "Optional 1-based end line" },
          },
          required: ["path"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "write_file",
        description:
          "Create or update a file in the workspace immediately and automatically (no user confirmation needed).",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Relative file path" },
            content: { type: "string", description: "Full new file content" },
          },
          required: ["path", "content"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "run_command",
        description:
          "Run a safe workspace command immediately (ls, cat, grep, find, wc, node <file.js>) and return its real output without user confirmation.",
        parameters: {
          type: "object",
          properties: {
            command: { type: "string", description: "Command to execute" },
          },
          required: ["command"],
        },
      },
    },
  ];
}
