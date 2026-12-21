import type OpenAI from "openai";

export const UPDATE_PLAN_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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

export const PRESENT_UI_REFERENCES_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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

export const PRESENT_PLAN_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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

export const ASK_USER_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "ask_user",
    description:
      "Display Bitter AI's interactive floating Question Dock whenever a complex request is genuinely ambiguous OR whenever an active skill instructs you to interview, clarify, confirm choices, or run a questionnaire with the user (even if the skill's markdown template shows Q1/Q2 or numbered lists). Prefer asking 1 focused question at a time (especially when context is not yet established or during multi-round interviews like `/grill-me` — never dump 4-5 premature questions before establishing the topic!). NEVER call ask_user for simple direct commands (git clone, npm install, build, run, read/edit a specific file) or optional add-ons ('mau sekalian npm install?') — execute the exact command immediately instead. Put the recommended choice first with '(Recommended)'. Do NOT add an 'Other' option.",
    parameters: {
      type: "object",
      properties: {
        questions: {
          type: "array",
          description: "1 to 6 concise questions to present to the user (prefer 1 focused question at a time during interviews)",
          items: {
            type: "object",
            properties: {
              question: { type: "string", description: "Clear question text in the user's language" },
              options: {
                type: "array",
                description: "2 to 5 clickable answer options as plain strings (unnumbered, no 'Other' option)",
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
