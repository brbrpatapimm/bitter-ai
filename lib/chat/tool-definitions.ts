import "server-only";
import type OpenAI from "openai";
import type { ActiveMcpToolBinding } from "@/lib/mcp-client";
import type { AgentExecutionMode } from "@/lib/types";

export interface ToolMetadata {
  category: "fs" | "shell" | "web" | "desktop" | "vision" | "memory" | "plan" | "mcp" | "other";
  readOnly: boolean;
  mutatesFiles: boolean;
  controlsDesktop: boolean;
}

const READ_ONLY_TOOL_NAMES = new Set([
  "read_file",
  "list_files",
  "grep_search",
  "glob_search",
  "search_code",
  "find_symbol",
  "get_dependency_graph",
  "repo_map",
  "find_callers",
  "read_symbol",
  "lsp_query",
  "semantic_code_search",
  "git_inspect",
  "lsp_diagnostics",
  "web_search",
  "scrape_url",
  "deep_research",
  "reverse_image_search",
  "inspect_image",
  "inspect_video",
  "capture_screenshot",
  "inspect_app_ui",
  "get_screen_activity",
  "session_search",
  "load_skill",
  "read_skill",
  "list_checkpoints",
  "preview_web",
  "compare_images",
]);

const FILE_MUTATING_TOOL_NAMES = new Set([
  "write_file",
  "edit_file",
  "rollback_checkpoint",
  "convert_pdf_to_editable_pptx",
  "solve_with_tournament",
]);

const DESKTOP_TOOL_NAMES = new Set([
  "control_app",
  "inspect_app_ui",
  "capture_screenshot",
  "get_screen_activity",
]);

export function getToolMetadata(name: string): ToolMetadata {
  if (name.startsWith("mcp__")) {
    return { category: "mcp", readOnly: false, mutatesFiles: false, controlsDesktop: false };
  }
  const readOnly = READ_ONLY_TOOL_NAMES.has(name);
  const mutatesFiles = FILE_MUTATING_TOOL_NAMES.has(name);
  const controlsDesktop = DESKTOP_TOOL_NAMES.has(name);
  const category: ToolMetadata["category"] =
    controlsDesktop ? "desktop"
    : name === "run_command" || name === "run_verification" || name === "git_action" || name === "start_dev_server" || name === "stop_dev_server" ? "shell"
    : name === "web_search" || name === "scrape_url" || name === "deep_research" || name === "reverse_image_search" ? "web"
    : name === "inspect_image" || name === "inspect_video" || name === "preview_web" || name === "compare_images" || name === "generate_image" ? "vision"
    : name === "manage_memory" || name === "session_search" || name === "distill_skill" || name === "load_skill" ? "memory"
    : name === "update_plan" || name === "ask_user" || name === "present_plan" ? "plan"
    : mutatesFiles ||
        name === "read_file" ||
        name === "list_files" ||
        name === "grep_search" ||
        name === "glob_search" ||
        name === "search_code" ||
        name === "find_symbol" ||
        name === "get_dependency_graph" ||
        name === "repo_map" ||
        name === "find_callers" ||
        name === "read_symbol" ||
        name === "lsp_query" ||
        name === "semantic_code_search" ||
        name === "lsp_diagnostics"
      ? "fs"
    : "other";
  return { category, readOnly, mutatesFiles, controlsDesktop };
}

const UPDATE_PLAN_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "update_plan",
    description:
      "Show the user a clean, committed live checklist of the steps you are carrying out (Antigravity style).\n" +
      "When to use:\n" +
      "- Call once you commit to an ordered list of 3 to 8 distinct steps (bug fix, feature build, refactor, audit, or research pipeline).\n" +
      "- SKIP for 1-2 step tasks, pure Q&A, or open-ended exploration where concrete steps aren't known yet — NEVER invent filler steps.\n" +
      "How to use:\n" +
      "- Always send the FULL ordered list (each call replaces the previous list). Commit the complete plan upfront so steps do not randomly grow mid-turn (only re-plan when scope genuinely changes).\n" +
      "- Call in parallel with the first tool call of a step: once at the start (first step 'in_progress', rest 'pending'), then each time you advance (mark finished step 'done' and next step 'in_progress' in the same call), and once more with all steps 'done' before your final reply.\n" +
      "Titles:\n" +
      "- Short, specific, imperative (2-6 words) in plain user-friendly language matching the user's prompt language (e.g. 'Fix scroll physics & sidebar', 'Optimize StreamingMarkdown rendering', 'Perbaiki validasi login & tes').\n" +
      "- NO step numbers/IDs ('Step 1:', '0.1', 'P0'), NO generic robotic labels ('Analyze request', 'Inspect files', 'Run command', 'Drafting response', 'Summarize & respond'), and group small related edits into one clear milestone.",
    parameters: {
      type: "object",
      properties: {
        steps: {
          type: "array",
          description: "Full ordered list of committed task steps (3-8 ideal, max 12). Replaces any previous list.",
          items: {
            type: "object",
            properties: {
              title: {
                type: "string",
                description: "Short, specific imperative title (2-6 words) in plain user-friendly language matching the user's prompt",
              },
              status: {
                type: "string",
                enum: ["pending", "in_progress", "done", "skipped", "failed"],
              },
            },
            required: ["title", "status"],
          },
        },
      },
      required: ["steps"],
    },
  },
};

const WEB_SEARCH_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "web_search",
    description:
      "Search the live internet using Bitter's Vane multi-source metasearch (Web, Social/Reddit/Bluesky/YouTube/TikTok/Instagram/X/Facebook/LinkedIn, Academic/arXiv/OpenAlex, Discussions/HN/StackOverflow/Reddit, Code/GitHub, News, optional SearXNG) and return ranked titles, URLs, and snippets.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Search query (e.g. 'Next.js 15 app router docs', 'latest gold price IDR')",
        },
        source: {
          type: "string",
          enum: ["all", "web", "social", "academic", "discussions", "code", "news"],
          description:
            "Optional Vane focus source (default 'all'; use 'social' for Reddit, Bluesky, YouTube, TikTok, Instagram, X, Facebook, LinkedIn)",
        },
        max_results: {
          type: "number",
          description: "Number of search results to return (1-12, default 8)",
        },
      },
      required: ["query"],
    },
  },
};

const SCRAPE_URL_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "scrape_url",
    description:
      "Fetch and scrape any public webpage or API endpoint (http/https) on the internet into clean Markdown, structured JSON (Schema.org JSON-LD, OpenGraph, Markdown tables, headings), extracted links, or raw text/JSON. Automatically handles JavaScript-rendered websites and already-open Brave/Chrome browser tabs.",
    parameters: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "Full URL to scrape (e.g. 'https://example.com' or 'https://docs.github.com/...')",
        },
        mode: {
          type: "string",
          enum: ["markdown", "structured", "links", "raw"],
          description:
            "Output format: 'markdown' (clean readable content + metadata header, default), 'structured' (JSON-LD, product prices/ratings, Markdown tables, headings, metadata), 'links' (list page hyperlinks), or 'raw' (raw text/JSON)",
        },
      },
      required: ["url"],
    },
  },
};

const REVERSE_IMAGE_SEARCH_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "reverse_image_search",
    description:
      "Search the public web for the origin, related news articles, products, locations, or exact/cropped copies of an image using official Google Lens (SerpAPI) and/or TinEye APIs. Automatically uses an attached image from the user's message if neither image_url nor local_path is passed.",
    parameters: {
      type: "object",
      properties: {
        image_url: {
          type: "string",
          description: "Public http(s):// URL of the image to look up (supported by both Google Lens and TinEye).",
        },
        local_path: {
          type: "string",
          description: "Optional local image file path in the active workspace (supported directly by TinEye API).",
        },
        max_results: {
          type: "number",
          description: "Maximum matches to return (1-20, default 10).",
        },
      },
    },
  },
};

const CONVERT_PDF_TO_PPTX_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "convert_pdf_to_editable_pptx",
    description:
      "Convert any local PDF (including scanned / NotebookLM / Canva visual slide decks) into a visually-faithful, 100% text-editable PowerPoint (.pptx). Preserves all original photos, illustrations, diagrams, and colors via OpenCV inpainting while placing native editable TextBoxes at exact coordinates.",
    parameters: {
      type: "object",
      properties: {
        input_pdf: {
          type: "string",
          description: "Path to the input PDF (e.g. the `saved_path` from `<attached_file>` or a local PDF path).",
        },
        output_pptx: {
          type: "string",
          description: "Output `.pptx` path inside the active workspace (e.g. 'Paparan_Editable.pptx').",
        },
        max_pages: {
          type: "number",
          description: "Optional max pages to convert (1-60, default 30).",
        },
        clean_watermark: {
          type: "boolean",
          description: "Erase tiny bottom-right slide generator watermarks (default true).",
        },
      },
      required: ["input_pdf", "output_pptx"],
    },
  },
};

const INSPECT_VIDEO_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "inspect_video",
    description:
      "Watch and analyze any local video file (.mp4, .mov, .webm, .mkv, .avi) by sampling evenly spaced timestamped keyframes via OpenCV and inspecting them with multimodal Vision (great for UI bug screen recordings, animations, and demos).",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Path to the local video file (relative to workspace or absolute).",
        },
        question: {
          type: "string",
          description: "What to look for or analyze across the video frames.",
        },
        max_frames: {
          type: "number",
          description: "Number of evenly spaced keyframes to sample (2-10, default 6).",
        },
      },
      required: ["path"],
    },
  },
};

const PREVIEW_WEB_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "preview_web",
    description:
      "Render any local HTML file or live localhost/URL in a warm headless browser across desktop (1440x900) and mobile (390x844), capture compressed screenshots, detect horizontal overflow/broken images/fonts/JS errors, AND optionally execute interactive steps (click/press/type/wait) to verify DOM/canvas state changes. ALWAYS pass `interactions` when testing games, forms, filters, or interactive apps so dead controls are caught immediately.",
    parameters: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "Local HTML file path (e.g. 'index.html') or URL (e.g. 'http://127.0.0.1:3456').",
        },
        full_page: {
          type: "boolean",
          description: "Capture full scrollable page height (default false for above-the-fold hero).",
        },
        desktop_only: {
          type: "boolean",
          description: "Render desktop 1440x900 only instead of both desktop and mobile (default false).",
        },
        wait_ms: {
          type: "number",
          description: "Wait time in ms after navigation for fonts/animations to settle (200-4000, default 650).",
        },
        interactions: {
          type: "array",
          description:
            "Optional interactive verification steps run after initial render (max 12) to prove buttons, keyboard controls, forms, or canvas game loops actually respond and change DOM/canvas state.",
          items: {
            type: "object",
            properties: {
              action: {
                type: "string",
                enum: ["click", "press", "type", "wait", "assert_text", "assert_selector", "assert_absent"],
                description: "Interaction or E2E DOM assertion type.",
              },
              selector: {
                type: "string",
                description: "CSS selector for 'click' or 'type' (e.g. '#startBtn', 'button.filter').",
              },
              key: {
                type: "string",
                description: "Keyboard key for 'press' (e.g. 'ArrowRight', 'ArrowDown', 'Space', 'Enter').",
              },
              text: {
                type: "string",
                description: "Text to type for 'type'.",
              },
              wait_ms: {
                type: "number",
                description: "Delay in ms after this step (50-3000).",
              },
            },
            required: ["action"],
          },
        },
      },
      required: ["target"],
    },
  },
};

const GENERATE_IMAGE_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "generate_image",
    description:
      "Generate or source a real high-resolution visual image (hero scene, product photography, architectural/editorial visual) and save it into the workspace so landing pages and UI have real imagery instead of empty SVG wireframes. You can batch multiple `generate_image` calls with distinct `save_path` values in a single turn — they run in parallel! ALWAYS prefer batched `generate_image` over writing manual PowerShell image-download scripts.",
    parameters: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "Concise English visual description of the subject, lighting, and composition (no text overlays).",
        },
        save_path: {
          type: "string",
          description: "Optional destination path relative to workspace (e.g. 'assets/hero.jpg').",
        },
        aspect_ratio: {
          type: "string",
          enum: ["16:9", "4:3", "1:1", "3:4", "9:16"],
          description: "Target framing aspect ratio (default '16:9').",
        },
        style: {
          type: "string",
          enum: ["editorial", "monochrome", "minimal", "photorealistic", "illustration"],
          description: "Optional visual art-direction style.",
        },
        embed_data_url: {
          type: "boolean",
          description: "When true, also return a compact base64 dataUrl (if <=450KB) for single-file HTML embedding.",
        },
      },
      required: ["prompt"],
    },
  },
};

const MANAGE_DEV_SERVER_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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

const LOAD_MCP_TOOLS_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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

const PRESENT_UI_REFERENCES_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "present_ui_references",
    description:
      "Present 2 to 6 interactive visual UI/UX design references directly inside Bitter AI's Side-by-Side Preview Studio. ALWAYS call this tool whenever the user asks for UI/UX, GUI (including game/Minecraft mod GUIs), layout, dashboard, loading screen, button, or component design references — NEVER reply with plain text bullets alone. Each option's `html` must be a self-contained HTML+CSS (and optional tiny vanilla JS) visual mockup that renders cleanly in a dark obsidian viewport with real interactive states (hover, toggles, tabs, sliders).",
    parameters: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "Short showcase title (e.g. 'Minecraft Auto Farm GUI')",
        },
        summary: {
          type: "string",
          description: "Optional 1-line summary of the design options",
        },
        options: {
          type: "array",
          description: "2 to 6 distinct visual UI reference options",
          items: {
            type: "object",
            properties: {
              title: { type: "string", description: "Option name (e.g. 'Dark ClickGUI')" },
              subtitle: { type: "string", description: "Short 1-line style description" },
              badge: { type: "string", description: "Optional tag (e.g. 'Recommended', 'Minimal')" },
              html: {
                type: "string",
                description:
                  "Complete self-contained HTML+CSS (+ optional inline <script>) mockup rendering this UI option cleanly inside a sandboxed iframe.",
              },
            },
            required: ["title", "html"],
          },
        },
      },
      required: ["title", "options"],
    },
  },
};

const PRESENT_PLAN_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "present_plan",
    description:
      "Display Bitter AI's clean, Vibe-Coder-friendly Plan Card (Summary + Steps Ghost) with an Approve & Run button. Call this whenever the user enters planning mode, asks to see/draft a plan (e.g. 'masuk ke mode planning', 'tampilkan /plan', 'buatkan rencana', 'plan first'), OR when a task is large/architectural enough to confirm before modifying files. Keep `title`, `summary`, and `steps` strictly in plain everyday language matching the user's prompt — ZERO coding jargon, ZERO internal symbol/file names, ZERO CLI commands. NEVER call this for small edits, simple fixes, Q&A, or when the user says 'langsung aja' / 'just do it'.",
    parameters: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "Short plain-language title in the user's language (max 80 chars)",
        },
        summary: {
          type: "string",
          description:
            "1 concise plain-language sentence explaining what changes and how it looks/feels to the user (zero technical jargon)",
        },
        steps: {
          type: "array",
          description: "3 to 6 concise, plain-language steps (zero jargon)",
          items: { type: "string" },
        },
      },
      required: ["title", "summary", "steps"],
    },
  },
};

const ASK_USER_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "ask_user",
    description:
      "Display an interactive multiple-choice question card ONLY when a complex request is genuinely ambiguous and cannot proceed without a user design/architecture choice. NEVER call ask_user for simple direct commands (git clone, npm install, build, run, read/edit a specific file) or optional add-ons ('mau sekalian npm install?') — execute the exact command immediately instead. Put the recommended choice first with '(Recommended)'. Do NOT add an 'Other' option.",
    parameters: {
      type: "object",
      properties: {
        questions: {
          type: "array",
          description: "1 to 4 concise questions to present to the user",
          items: {
            type: "object",
            properties: {
              question: { type: "string", description: "Clear question text in the user's language" },
              options: {
                type: "array",
                description: "2 to 5 clickable answer options (unnumbered, no 'Other' option)",
                items: { type: "string" },
              },
              is_multi_select: {
                type: "boolean",
                description: "Set true if the user can select multiple options",
              },
            },
            required: ["question", "options"],
          },
        },
      },
      required: ["questions"],
    },
  },
};

const READ_SKILL_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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

const SPAWN_SUBAGENTS_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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

const MESSAGE_SUBAGENT_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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

const SOLVE_WITH_TOURNAMENT_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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

const READ_PROJECT_DOC_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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

const MANAGE_HABITS_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "manage_habits",
    description:
      "Manage global user habits in ~/.bitter-ai/HABITS.md (tagged with scope 'global', 'project:<slug>', or 'stack:<type>'). Use 'confirm' when user approves a suggested habit, 'save' when user explicitly requests an automatic recurring behavior, 'list', or 'remove'.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "save", "confirm", "remove"] },
        id: { type: "string", description: "Habit ID (for confirm or remove)" },
        scope: {
          type: "string",
          description: "'global' (default), 'project:<slug>', or 'stack:<gradle|node|rust|python|tauri>'",
        },
        trigger: {
          type: "string",
          description: "Trigger event: 'always', 'after_build', 'after_bugfix', 'on_release', 'ui_design', 'smoke_test'",
        },
        action_text: {
          type: "string",
          description: "Concise habit behavior instruction (for save)",
        },
        safety: {
          type: "string",
          enum: ["auto", "confirm"],
          description: "'auto' for safe local actions; 'confirm' for public/irreversible actions like push/release",
        },
      },
      required: ["action"],
    },
  },
};

const MANAGE_ENGINEERING_TASKS_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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

const SAVE_MEMORY_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "save_memory",
    description:
      "Save a concise, durable lesson, user preference, coding convention, or project fact to persistent Auto-Memory so Bitter AI remembers it across future sessions.",
    parameters: {
      type: "object",
      properties: {
        note: {
          type: "string",
          description: "Concise factual note to remember (1-2 sentences)",
        },
        scope: {
          type: "string",
          enum: ["workspace", "global"],
          description: "'workspace' for project-specific conventions (default), 'global' for user-wide preferences",
        },
      },
      required: ["note"],
    },
  },
};

const MANAGE_MEMORY_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "manage_memory",
    description:
      "Curate Bitter Memory bounded persistent store (MEMORY.md up to 3000 chars for verified facts/conventions; USER.md up to 2000 chars for user preferences). Supports add, replace (by old_text), or remove.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["add", "replace", "remove"] },
        target: { type: "string", enum: ["memory", "user"] },
        content: { type: "string", description: "New memory entry text (for add/replace)" },
        old_text: { type: "string", description: "Existing substring to match (for replace/remove)" },
      },
      required: ["action", "target"],
    },
  },
};

const LEARN_SKILL_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "learn_skill",
    description:
      "Distill a verified multi-step workflow or debugging fix into a reusable SKILL.md procedure under ~/.bitter-ai/skills so future turns can apply it automatically.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Short kebab-case or readable skill title" },
        description: { type: "string", description: "When to trigger this skill (1-2 sentences)" },
        triggers: { type: "array", items: { type: "string" }, description: "Trigger keywords" },
        procedure: { type: "array", items: { type: "string" }, description: "Ordered procedural steps" },
        pitfalls: { type: "array", items: { type: "string" }, description: "Known pitfalls to avoid" },
        verification: { type: "string", description: "How to verify success" },
      },
      required: ["name", "description", "procedure"],
    },
  },
};

const SESSION_SEARCH_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "session_search",
    description:
      "Search past conversations and decisions for keyword matches or earlier debugging context across sessions.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords or phrase to recall from previous chats" },
        limit: { type: "number", description: "Maximum matching snippets (1-12)" },
      },
      required: ["query"],
    },
  },
};

const LSP_DIAGNOSTICS_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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

const DEEP_RESEARCH_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "deep_research",
    description:
      "Run Bitter Vane + Deep Research: classifies focus sources (Web, Social, Academic, Discussions, Code, News), runs multi-angle parallel metasearch with optional recursive Round-2 follow-up queries, authority-ranks diverse domains, extracts relevance-filtered excerpts & public social metadata (Reddit/Bluesky/oEmbed + optional local workspace docs), renders citation cards (.md/PDF + follow-ups), and returns a numbered [1..N] evidence pack.",
    parameters: {
      type: "object",
      properties: {
        topic: {
          type: "string",
          description: "The research topic or question to investigate deeply",
        },
        mode: {
          type: "string",
          enum: ["speed", "balanced", "quality"],
          description: "Vane optimization mode: speed (fast 2 queries), balanced (default 3 queries), quality (deep recursive 2-round)",
        },
        sources: {
          type: "array",
          items: {
            type: "string",
            enum: ["web", "social", "academic", "discussions", "code", "news"],
          },
          description: "Optional Vane focus sources (e.g. ['web', 'social', 'news'])",
        },
        angles: {
          type: "array",
          items: { type: "string" },
          description: "Optional 2-5 specific search sub-queries / research angles",
        },
        max_sources: {
          type: "number",
          description: "Maximum unique sources to gather (4-12, default 10)",
        },
        depth: {
          type: "number",
          enum: [1, 2],
          description: "1 = fast single parallel pass, 2 = recursive Round-2 deep follow-up",
        },
        include_local: {
          type: "boolean",
          description: "Set true to combine local workspace docs with live web sources (hybrid research)",
        },
      },
      required: ["topic"],
    },
  },
};

const SCHEDULE_AUTOMATION_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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


export function sanitizeToolParameters(raw: unknown): OpenAI.FunctionParameters {
  const cleanNode = (node: unknown, depth = 0): unknown => {
    if (depth > 6 || !node || typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map((v) => cleanNode(v, depth + 1));
    const rec = node as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      // Strip JSON Schema meta-keywords that strict OpenAI-compat providers (OVH, Mistral, etc.) reject with 400
      if (
        k === "$schema" ||
        k === "$id" ||
        k === "$defs" ||
        k === "definitions" ||
        k === "additionalProperties" ||
        k === "examples" ||
        k === "title"
      ) {
        continue;
      }
      out[k] = cleanNode(v, depth + 1);
    }
    return out;
  };

  if (!raw || typeof raw !== "object") {
    return { type: "object", properties: {} };
  }
  const cleaned = cleanNode(raw, 0) as Record<string, unknown>;
  if (cleaned.type !== "object") cleaned.type = "object";
  if (!cleaned.properties || typeof cleaned.properties !== "object") {
    cleaned.properties = {};
  }
  return cleaned as OpenAI.FunctionParameters;
}

export function buildAgentTools(
  isLocalMode: boolean,
  localCwd: string,
  hasSkills: boolean,
  mcpBindings: ActiveMcpToolBinding[],
  executionMode: AgentExecutionMode,
  autoMemoryEnabled: boolean,
  hasLazyMcp = false
): OpenAI.Chat.Completions.ChatCompletionTool[] {
  const isPlanMode = executionMode === "plan";
  const mcpToolDefs: OpenAI.Chat.Completions.ChatCompletionTool[] = mcpBindings.map(
    (b) => ({
      type: "function",
      function: {
        name: b.functionName,
        description: `[MCP: ${b.server.name}] ${b.tool.description}`.slice(0, 500),
        parameters: sanitizeToolParameters(b.tool.inputSchema),
      },
    })
  );

  const filterForMode = (tools: OpenAI.Chat.Completions.ChatCompletionTool[]) =>
    isPlanMode
      ? tools.filter(
          (t) =>
            t.type === "function" &&
            t.function.name !== "write_file" &&
            t.function.name !== "edit_file" &&
            t.function.name !== "run_command" &&
            t.function.name !== "git_action" &&
            t.function.name !== "run_verification" &&
            t.function.name !== "rollback_checkpoint" &&
            t.function.name !== "solve_with_tournament" &&
            t.function.name !== "control_app"
        )
      : tools;

  if (isLocalMode) {
    return filterForMode([
      UPDATE_PLAN_TOOL,
      PRESENT_PLAN_TOOL,
      ASK_USER_TOOL,
      PRESENT_UI_REFERENCES_TOOL,
      ...(hasLazyMcp ? [LOAD_MCP_TOOLS_TOOL] : []),
      SPAWN_SUBAGENTS_TOOL,
      MESSAGE_SUBAGENT_TOOL,
      SOLVE_WITH_TOURNAMENT_TOOL,
      DEEP_RESEARCH_TOOL,
      SCHEDULE_AUTOMATION_TOOL,
      WEB_SEARCH_TOOL,
      SCRAPE_URL_TOOL,
      REVERSE_IMAGE_SEARCH_TOOL,
      CONVERT_PDF_TO_PPTX_TOOL,
      INSPECT_VIDEO_TOOL,
      PREVIEW_WEB_TOOL,
      GENERATE_IMAGE_TOOL,
      MANAGE_DEV_SERVER_TOOL,
      SESSION_SEARCH_TOOL,
      LSP_DIAGNOSTICS_TOOL,
      READ_PROJECT_DOC_TOOL,
      MANAGE_ENGINEERING_TASKS_TOOL,
      ...(autoMemoryEnabled
        ? [SAVE_MEMORY_TOOL, MANAGE_MEMORY_TOOL, MANAGE_HABITS_TOOL, LEARN_SKILL_TOOL]
        : []),
      {
        type: "function",
        function: {
          name: "capture_screenshot",
          description:
            "Capture a live screenshot of either a specific application window (e.g. 'brave', 'chrome', 'discord', 'code', 'spotify') OR the full Windows desktop screen, display the captured photo directly inside the chat UI, and visually analyze what is visible.",
          parameters: {
            type: "object",
            properties: {
              app: {
                type: "string",
                description:
                  "Optional application or window name to capture specifically (e.g. 'brave', 'chrome', 'discord', 'code', 'youtube'). Omit to capture the full desktop.",
              },
              question: {
                type: "string",
                description:
                  "What to inspect or extract from the captured screenshot (optional)",
              },
            },
          },
        },
      },
      {
        type: "function",
        function: {
          name: "get_screen_activity",
          description:
            "Inspect the user's current foreground app, window title, open desktop windows, and recent background monitor activity timeline.",
          parameters: {
            type: "object",
            properties: {},
          },
        },
      },
      ...(hasSkills ? [READ_SKILL_TOOL] : []),
      {
        type: "function",
        function: {
          name: "inspect_image",
          description: `Visually inspect, read text (OCR), and analyze an image file on the user's local computer (png, jpg, jpeg, webp, gif, bmp) relative to ${localCwd} or via absolute Windows path.`,
          parameters: {
            type: "object",
            properties: {
              path: {
                type: "string",
                description: "Local image file path (e.g. 'Bitter Logo.png' or 'C:\\Users\\Administrator\\Desktop\\screenshot.png')",
              },
              question: {
                type: "string",
                description: "Specific question or analysis instruction about the image",
              },
            },
            required: ["path"],
          },
        },
      },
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
      {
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
      },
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
      {
        type: "function",
        function: {
          name: "inspect_app_ui",
          description:
            "Inspect interactive UI elements (buttons, links, inputs, textareas, tabs, options, tooltips) of ANY open Windows application (e.g. 'brave', 'chrome', 'youtube', 'spotify', 'discord', 'code', 'notepad') purely in the background without stealing focus. When Brave/Chrome CDP is active, reads the live browser DOM in <50ms!",
          parameters: {
            type: "object",
            properties: {
              app: {
                type: "string",
                description: "Target application process name or window title substring (e.g. 'brave', 'youtube', 'spotify', 'discord')",
              },
              search: {
                type: "string",
                description: "Optional case-insensitive filter (e.g. 'play', 'pause', 'search', 'tambahkan', 'pertanyaan', 'send')",
              },
              tab_match: {
                type: "string",
                description: "Optional browser tab URL/title filter when CDP is active (e.g. 'forms', 'youtube', 'docs.google')",
              },
            },
            required: ["app"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "control_app",
          description:
            "Control ANY open Windows desktop application or browser tab in the background (Brave, Chrome, Google Forms, YouTube, Spotify, Discord, VS Code, Notepad, etc.). When browser CDP is active, executes navigate_url, search_youtube, media, click_element, type_text, press_key, scroll, batch (up to 30 DOM steps in 1 call!), and eval_js 100% silently in the background in ~20-150ms. NEVER install playwright or write scripts to Downloads — use 'batch' or 'eval_js' directly!",
          parameters: {
            type: "object",
            properties: {
              app: {
                type: "string",
                description: "Target app name or window title substring (e.g. 'brave', 'chrome', 'youtube', 'spotify', 'discord', 'notepad')",
              },
              action: {
                type: "string",
                enum: [
                  "list_apps",
                  "list_tabs",
                  "enable_browser_cdp",
                  "search_youtube",
                  "navigate_url",
                  "media",
                  "click_element",
                  "click_xy",
                  "mouse_position",
                  "mouse_move",
                  "mouse_click",
                  "mouse_drag",
                  "mouse_sequence",
                  "type_text",
                  "press_key",
                  "scroll",
                  "window",
                  "launch",
                  "batch",
                  "eval_js",
                  "whatsapp_send",
                  "google_forms_build",
                  "check_page_health",
                  "extract_page",
                ],
                description:
                  "Full Computer Use & App Control (active automatically on local Windows desktop): 'mouse_position' (inspect cursor & virtual/primary screen bounds + active window), 'mouse_move' (smooth cubic-eased move/hover), 'mouse_click' (smooth move + left/right/double/triple/middle click), 'mouse_drag' (smooth drag-and-drop), 'mouse_sequence' (Bitter Device atomic sequence of up to 12 mouse steps), 'scroll' (4-way up/down/left/right); plus 'extract_page', 'whatsapp_send', 'google_forms_build', 'batch', 'eval_js', 'search_youtube', 'navigate_url', 'list_tabs', 'enable_browser_cdp', 'list_apps', 'launch', 'media', 'click_element', 'click_xy', 'type_text', 'press_key', 'window'.",
              },
              screen: {
                type: "boolean",
                description:
                  "Set true to target the full Windows virtual screen coordinates instead of a specific app window (for mouse_move, mouse_click, mouse_drag, mouse_sequence, scroll).",
              },
              contact: {
                type: "string",
                description: "Contact name to search and message on WhatsApp Web (for action='whatsapp_send')",
              },
              messages: {
                type: "array",
                items: { type: "string" },
                description:
                  "Optional list of up to 15 messages to send sequentially in a SINGLE verified whatsapp_send call (e.g. ['Test_1', 'Test_2', 'Test_3']).",
              },
              extract_mode: {
                type: "string",
                enum: ["auto", "article", "tables", "items", "forms", "links"],
                description:
                  "Extraction mode for action='extract_page' (default 'auto' extracts metadata, tables, repeating cards/prices, forms, and clean main text).",
              },
              form_title: {
                type: "string",
                description: "Google Form title (for action='google_forms_build')",
              },
              form_description: {
                type: "string",
                description: "Google Form description (for action='google_forms_build')",
              },
              questions: {
                type: "array",
                description: "List of up to 15 Google Form questions (for action='google_forms_build')",
                items: {
                  type: "object",
                  properties: {
                    question: { type: "string" },
                    options: { type: "array", items: { type: "string" } },
                  },
                  required: ["question"],
                },
              },
              search: {
                type: "string",
                description: "Optional app filter when action='list_apps'",
              },
              url: {
                type: "string",
                description: "Full URL to navigate to (for action='navigate_url', e.g. 'https://youtube.com/results?search_query=Tarot+Feast')",
              },
              open_new_tab: {
                type: "boolean",
                description: "For action='navigate_url': set true when the user asks to open a NEW tab (keeps existing tabs intact)",
              },
              query: {
                type: "string",
                description: "Search query for action='search_youtube' (e.g. 'Tarot Feast')",
              },
              autoplay: {
                type: "boolean",
                description: "For action='search_youtube': set true to automatically open and play the #1 search result video",
              },
              tab_match: {
                type: "string",
                description: "Optional tab URL/title filter when controlling Brave/Chrome via CDP (e.g. 'youtube', 'forms')",
              },
              media_action: {
                type: "string",
                enum: ["play", "pause", "play_pause", "next", "previous", "mute", "volume_up", "volume_down"],
                description: "Required when action='media'",
              },
              element_name: {
                type: "string",
                description: "UI element label/text/aria-label/tooltip to click or type into (e.g. 'Tambahkan pertanyaan', 'Judul formulir', 'Play (k)')",
              },
              selector: {
                type: "string",
                description: "Optional CSS selector for precise CDP browser targeting (used by click_element / type_text)",
              },
              clear_first: {
                type: "boolean",
                description: "For action='type_text': select-all and clear existing text before typing (default true when element_name/selector is given)",
              },
              x: { type: "number", description: "Pixel X inside target window or virtual screen (for mouse_move, mouse_click, click_xy, scroll)" },
              y: { type: "number", description: "Pixel Y inside target window or virtual screen (for mouse_move, mouse_click, click_xy, scroll)" },
              x_pct: { type: "number", description: "Percentage X 0-100 inside target window or screen (for mouse_move, mouse_click, click_xy, scroll)" },
              y_pct: { type: "number", description: "Percentage Y 0-100 inside target window or screen (for mouse_move, mouse_click, click_xy, scroll)" },
              from_x: { type: "number", description: "Drag start pixel X (for mouse_drag)" },
              from_y: { type: "number", description: "Drag start pixel Y (for mouse_drag)" },
              from_x_pct: { type: "number", description: "Drag start percentage X 0-100 (for mouse_drag)" },
              from_y_pct: { type: "number", description: "Drag start percentage Y 0-100 (for mouse_drag)" },
              to_x: { type: "number", description: "Drag destination pixel X (for mouse_drag)" },
              to_y: { type: "number", description: "Drag destination pixel Y (for mouse_drag)" },
              to_x_pct: { type: "number", description: "Drag destination percentage X 0-100 (for mouse_drag)" },
              to_y_pct: { type: "number", description: "Drag destination percentage Y 0-100 (for mouse_drag)" },
              duration_ms: { type: "number", description: "Smooth cubic ease duration in ms (80-1500) for mouse_move/mouse_click/mouse_drag" },
              button: { type: "string", enum: ["left", "right", "double", "triple", "middle"] },
              text: { type: "string", description: "Text to type (for action='type_text')" },
              press_enter: { type: "boolean", description: "Press Enter after typing text" },
              keys: { type: "string", description: "Key or hotkey combo (e.g. 'Enter', 'Tab', 'k', 'space', 'ctrl+a', 'ctrl+t')" },
              direction: { type: "string", enum: ["up", "down", "left", "right"] },
              amount: { type: "number", description: "Scroll ticks 1-12" },
              mouse_steps: {
                type: "array",
                description: "For action='mouse_sequence': ordered list of 1-12 atomic smooth Win32 mouse/keyboard steps ('move', 'click', 'drag', 'scroll', 'wait', 'type', 'press_key') for Bitter Device multi-step workflows.",
                items: {
                  type: "object",
                  properties: {
                    action: { type: "string", enum: ["move", "click", "drag", "scroll", "wait", "type", "press_key"] },
                    x: { type: "number" },
                    y: { type: "number" },
                    x_pct: { type: "number" },
                    y_pct: { type: "number" },
                    from_x: { type: "number" },
                    from_y: { type: "number" },
                    from_x_pct: { type: "number" },
                    from_y_pct: { type: "number" },
                    to_x: { type: "number" },
                    to_y: { type: "number" },
                    to_x_pct: { type: "number" },
                    to_y_pct: { type: "number" },
                    button: { type: "string", enum: ["left", "right", "double", "triple", "middle"] },
                    direction: { type: "string", enum: ["up", "down", "left", "right"] },
                    scroll_amount: { type: "number" },
                    duration_ms: { type: "number" },
                    wait_ms: { type: "number" },
                    screen: { type: "boolean" },
                    label: { type: "string" },
                    text: { type: "string" },
                    clear_first: { type: "boolean" },
                    press_enter: { type: "boolean" },
                    keys: { type: "string" },
                  },
                  required: ["action"],
                },
              },
              window_action: { type: "string", enum: ["focus", "minimize", "maximize", "restore", "close"] },
              target: { type: "string", description: "App name, executable, or https:// URL (for action='launch')" },
              script: {
                type: "string",
                description: "For action='eval_js': JavaScript body to run inside the browser tab via CDP (wrapped in async IIFE, use 'return ...' to get JSON results back).",
              },
              steps: {
                type: "array",
                description: "For action='batch': ordered list of 1-30 browser DOM steps to execute over a single CDP connection.",
                items: {
                  type: "object",
                  properties: {
                    action: { type: "string", enum: ["click", "type", "press_key", "scroll", "wait", "eval_js", "navigate"] },
                    element_name: { type: "string" },
                    selector: { type: "string" },
                    text: { type: "string" },
                    clear_first: { type: "boolean" },
                    press_enter: { type: "boolean" },
                    keys: { type: "string" },
                    direction: { type: "string", enum: ["up", "down"] },
                    amount: { type: "number" },
                    wait_ms: { type: "number" },
                    script: { type: "string" },
                    url: { type: "string" },
                  },
                  required: ["action"],
                },
              },
              confirmed: {
                type: "boolean",
                description: "Set true ONLY after the user explicitly confirmed a previously flagged sensitive action.",
              },
            },
            required: ["action"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "compare_screenshots",
          description:
            "Compare two UI screenshots visually (Before vs After) and render an interactive Before/After split slider & pixel-diff card directly inside chat. Can compare two local image paths OR compare the previous screenshot against a fresh live capture of target_app/desktop.",
          parameters: {
            type: "object",
            properties: {
              target_app: {
                type: "string",
                description: "Optional app window name to capture as the fresh 'After' screenshot (e.g. 'brave', 'chrome', 'code')",
              },
              before_path: {
                type: "string",
                description: "Optional local path to the 'Before' image (if omitted, uses the most recent screenshot captured in this session)",
              },
              after_path: {
                type: "string",
                description: "Optional local path to the 'After' image (if omitted, captures a fresh live screenshot)",
              },
              question: {
                type: "string",
                description: "Optional question guiding the visual comparison analysis",
              },
            },
          },
        },
      },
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
      // Place external MCP tool schemas AFTER core file/terminal tools so core tools are never truncated
      ...mcpToolDefs,
    ]);
  }

  return filterForMode([
    UPDATE_PLAN_TOOL,
    PRESENT_PLAN_TOOL,
    ASK_USER_TOOL,
    PRESENT_UI_REFERENCES_TOOL,
    SPAWN_SUBAGENTS_TOOL,
    MESSAGE_SUBAGENT_TOOL,
    DEEP_RESEARCH_TOOL,
    SCHEDULE_AUTOMATION_TOOL,
    WEB_SEARCH_TOOL,
    SCRAPE_URL_TOOL,
    REVERSE_IMAGE_SEARCH_TOOL,
    SESSION_SEARCH_TOOL,
    ...(autoMemoryEnabled
      ? [SAVE_MEMORY_TOOL, MANAGE_MEMORY_TOOL, LEARN_SKILL_TOOL]
      : []),
    ...(hasSkills ? [READ_SKILL_TOOL] : []),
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
    ...mcpToolDefs,
  ]);
}
