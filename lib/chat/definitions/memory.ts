import type OpenAI from "openai";

export const MANAGE_HABITS_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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

export const SAVE_MEMORY_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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

export const MANAGE_MEMORY_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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

export const LEARN_SKILL_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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

export const SESSION_SEARCH_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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
