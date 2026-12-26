import type OpenAI from "openai";

export const MANAGE_DEV_SERVER_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "manage_dev_server",
    description:
      "Start, inspect logs, list, or cleanly stop a non-blocking background dev server (e.g. `npm run dev -- -p 3456`, `npx vite --port 5173`, `python -m http.server 4173`) so you can verify live localhost web apps via `preview_web(target='http://127.0.0.1:...')` without hanging `run_command`. NEVER use port 3000 (reserved by Bitter AI's desktop server).",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["start", "status", "logs", "list", "stop"],
          description: "Lifecycle action on a managed background dev server.",
        },
        command: {
          type: "string",
          description: "Command to launch (required for action='start', e.g. 'npm run dev -- -p 3456').",
        },
        port: {
          type: "number",
          description: "Expected free localhost port to probe until ready (NEVER 3000; use e.g. 3456, 4173, 5173, or 8080).",
        },
        ready_url: {
          type: "string",
          description: "Optional localhost URL to probe until HTTP response arrives.",
        },
        wait_ms: {
          type: "number",
          description: "Max ms to wait for server startup before returning (1500-30000, default 14000).",
        },
        server_id: {
          type: "string",
          description: "Server ID returned by action='start' (required for logs/status/stop).",
        },
        tail_lines: {
          type: "number",
          description: "Number of recent log lines to return for action='logs' (default 50).",
        },
      },
      required: ["action"],
    },
  },
};

export const LOAD_MCP_TOOLS_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "load_mcp_tools",
    description:
      "Inspect full parameter schemas and descriptions for connected lazy MCP servers or tools listed in `<mcp_servers>`. Pass `server` (e.g. 'tabler', 'minecraft-mcp', 'shadcn') and/or `query` (e.g. 'icon', 'inspect').",
    parameters: {
      type: "object",
      properties: {
        server: {
          type: "string",
          description: "Optional MCP server id or name (e.g. 'tabler', 'minecraft-mcp')",
        },
        query: {
          type: "string",
          description: "Optional keyword filter across MCP tool names and descriptions",
        },
      },
    },
  },
};

export const READ_SKILL_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "read_skill",
    description:
      "Read the full SKILL.md instructions for an installed skill listed in <available_skills> when that skill is relevant to the user's request.",
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Exact skill slug or name from <available_skills>",
        },
      },
      required: ["name"],
    },
  },
};

export const SPAWN_SUBAGENTS_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "spawn_subagents",
    description:
      "Delegate 1 to 8 independent subtasks to isolated parallel specialist sub-agents (planner, verifier, reviewer, coder, researcher). Scale count to prompt scope: 2-3 for focused multi-angle reviews, 3-5 for multi-layer repo/feature audits, 5-8 for full-codebase/multi-module sweeps, or match the user's requested count. Automatically runs with bounded concurrency and Tiered Fast/Smart routing.",
    parameters: {
      type: "object",
      properties: {
        tasks: {
          type: "array",
          description: "List of 1 to 8 independent subtasks to execute in parallel (1 per independent domain/module/review angle)",
          items: {
            type: "object",
            properties: {
              role: {
                type: "string",
                description: "Short role title (e.g. 'Plan Architect', 'Build Verifier', 'Security Reviewer', 'Frontend Coder', 'API Researcher')",
              },
              preset: {
                type: "string",
                enum: ["planner", "verifier", "reviewer", "coder", "researcher"],
                description: "Optional specialist preset defining read/verify/write tool scope and Fast vs Smart routing tier",
              },
              prompt: {
                type: "string",
                description: "Clear, self-contained instruction for this sub-agent",
              },
              allow_write: {
                type: "boolean",
                description: "Set true only if a coder sub-agent needs to edit files (ignored in Plan Mode and read-only presets)",
              },
              workspace: {
                type: "string",
                enum: ["inherit", "worktree"],
                description: "Set 'worktree' when spawning parallel writer sub-agents in a Git repo so each coder edits an isolated detached worktree and auto-merges clean diffs back without file conflicts.",
              },
            },
            required: ["role", "prompt"],
          },
        },
      },
      required: ["tasks"],
    },
  },
};

export const MESSAGE_SUBAGENT_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "message_subagent",
    description:
      "Send a targeted follow-up instruction to an existing stateful sub-agent (using its returned `id` from `spawn_subagents`) without losing its prior findings or context.",
    parameters: {
      type: "object",
      properties: {
        subagent_id: {
          type: "string",
          description: "The sub-agent session id returned by a previous spawn_subagents call (e.g. 'sub_a1b2c3d4')",
        },
        message: {
          type: "string",
          description: "Follow-up question or targeted task for this sub-agent",
        },
      },
      required: ["subagent_id", "message"],
    },
  },
};

export const SOLVE_WITH_TOURNAMENT_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "solve_with_tournament",
    description:
      "Multi-Model Git-Worktree Tournament Solver (Best-of-N): Spawns 2-3 isolated detached Git worktrees (zero impact on main working tree), races diverse frontier models (e.g. Gemini + Claude/DeepSeek) in parallel on a hard bug or refactor, runs the exact same verification command on every candidate, scores them objectively (verify pass > zero diagnostics > cleanest minimal diff), automatically applies the winning verified patch with rollback checkpoints, and cleans up all worktrees. Ideal when a tough bug still fails after 1-2 attempts.",
    parameters: {
      type: "object",
      properties: {
        problem: {
          type: "string",
          description:
            "Self-contained description of the bug, failing test output, relevant file paths, and acceptance criteria.",
        },
        verify_command: {
          type: "string",
          description:
            "Optional exact shell command to verify each candidate (e.g. 'npm test' or 'node --test foo.test.mjs'). Defaults to auto project test verification.",
        },
        candidates: {
          type: "number",
          description: "Number of parallel isolated candidates (2 or 3, default 2).",
        },
        apply_winner: {
          type: "boolean",
          description: "Automatically apply the verified winning patch into the workspace (default true).",
        },
      },
      required: ["problem"],
    },
  },
};

export const READ_PROJECT_DOC_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "read_project_doc",
    description:
      "Read a specific section (or compact summary) from workspace/session context docs (AGENTS.md, DESIGN.md, ARCHITECTURE.md, global HABITS.md, or rolling SESSION.md) without loading the full file into context.",
    parameters: {
      type: "object",
      properties: {
        doc: {
          type: "string",
          enum: ["AGENTS", "DESIGN", "ARCHITECTURE", "HABITS", "SESSION"],
          description: "Which context document to read",
        },
        section: {
          type: "string",
          description: "Optional heading/section name to fetch only that specific section",
        },
      },
      required: ["doc"],
    },
  },
};

export const MANAGE_SESSION_DOC_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "manage_session_doc",
    description:
      "Create, read, update, list, or delete custom Markdown docs tailored to this session (e.g., architecture.md, bugs.md, spec.md, api-notes.md, progression-notes.md). Choose whatever .md filenames best fit the work instead of forcing everything into task.md or plan.md.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "read", "write", "delete"],
          description: "Action to perform on session Markdown docs",
        },
        name: {
          type: "string",
          description: "Filename slug such as bugs.md, design-spec.md, or notes.md (required for read/write/delete; task/plan/session are reserved).",
        },
        content: {
          type: "string",
          description: "Full Markdown content to write (required for write).",
        },
      },
      required: ["action"],
    },
  },
};

export const MANAGE_ENGINEERING_TASKS_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "manage_engineering_tasks",
    description:
      "Manage Bitter AI's Agent Hub Engineering Control Center (SQLite Board tasks & multi-agent staged workflows: build_review_verify, plan_build_review, parallel_slices, deep_audit). Use when the user asks to break work into Board tasks, queue/run a multi-agent workflow in an isolated worktree, or inspect active Agent Hub runs.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "create_task", "run_workflow", "list_runs"],
          description: "Action to perform on Agent Hub",
        },
        title: {
          type: "string",
          description: "Concise task or workflow title (required for create_task)",
        },
        description: {
          type: "string",
          description: "Detailed task scope, acceptance criteria, or workflow prompt",
        },
        priority: {
          type: "string",
          enum: ["p0", "p1", "p2"],
          description: "Task priority (default p1)",
        },
        preset: {
          type: "string",
          enum: ["build_review_verify", "plan_build_review", "parallel_slices", "deep_audit"],
          description: "Multi-agent workflow preset (default build_review_verify)",
        },
        task_id: {
          type: "string",
          description: "Existing task id to launch with run_workflow",
        },
      },
      required: ["action"],
    },
  },
};

export const LSP_DIAGNOSTICS_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "lsp_diagnostics",
    description:
      "Inspect compiler, syntax, and type errors (TypeScript, JSON, Python, Rust, Go) for a specific file or workspace.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path to diagnose" },
      },
      required: ["path"],
    },
  },
};

export const SCHEDULE_AUTOMATION_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "schedule_automation",
    description:
      "Create a recurring scheduled background automation routine in Bitter AI (visible in the Automations sidebar) whenever the user asks to schedule or run a recurring task (e.g. daily AI news brief, periodic git/workspace check).",
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Short routine title (e.g. 'Daily AI News Brief')",
        },
        prompt: {
          type: "string",
          description: "The instruction Bitter AI will execute on each scheduled run",
        },
        interval_minutes: {
          type: "number",
          description: "Recurrence interval in minutes (5 to 10080, e.g. 60 for hourly, 1440 for daily)",
        },
      },
      required: ["name", "prompt", "interval_minutes"],
    },
  },
};
