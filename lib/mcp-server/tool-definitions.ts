export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const DEFAULT_PROTOCOL_VERSION = "2025-03-26";

export const BITTER_MCP_TOOLS = [
  {
    name: "bitter_list_files",
    description: "List files and folders in a local directory on the Bitter AI host machine.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "Absolute or relative directory path (optional)" } },
    },
  },
  {
    name: "bitter_read_file",
    description: "Read a local file on disk (code, text, JSON, CSV, PDF, DOCX, XLSX, PPTX).",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "File path to read" } },
      required: ["path"],
    },
  },
  {
    name: "bitter_write_file",
    description: "Create or overwrite a local file on disk.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path to write" },
        content: { type: "string", description: "Full file contents" },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "bitter_run_command",
    description: "Execute a shell/PowerShell command on the host PC (guarded by Bitter AI command safety policy).",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "Command to run" },
        cwd: { type: "string", description: "Optional working directory" },
      },
      required: ["command"],
    },
  },
  {
    name: "bitter_web_search",
    description:
      "Search the live internet using Bitter Vane metasearch (web, social, academic, discussions, code, news) and return titles, URLs, and snippets.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query" },
        source: {
          type: "string",
          enum: ["all", "web", "social", "academic", "discussions", "code", "news"],
          description: "Optional focus source (default 'all')",
        },
        max_results: { type: "number", description: "Max results (1-12)" },
      },
      required: ["query"],
    },
  },
  {
    name: "bitter_scrape_url",
    description:
      "Fetch and scrape a public webpage or API endpoint into clean Markdown, structured JSON (JSON-LD, tables, metadata), links, or raw text.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Public http:// or https:// URL" },
        mode: { type: "string", enum: ["markdown", "structured", "links", "raw"] },
      },
      required: ["url"],
    },
  },
  {
    name: "bitter_extract_page",
    description:
      "Scrape structured data (e-commerce products/prices, tables, emails, feeds, forms, clean text) from an open Brave/Chrome browser tab via CDP.",
    inputSchema: {
      type: "object",
      properties: {
        tab_match: { type: "string", description: "Optional tab URL/title keyword filter" },
        selector: { type: "string", description: "Optional CSS selector to scope extraction" },
        mode: {
          type: "string",
          enum: ["auto", "article", "tables", "items", "forms", "links"],
          description: "Extraction mode (default 'auto')",
        },
      },
    },
  },
  {
    name: "bitter_deep_research",
    description: "Run multi-angle Bitter Deep Research across multiple live web sources and return numbered cited evidence.",
    inputSchema: {
      type: "object",
      properties: {
        topic: { type: "string", description: "Research topic or question" },
        max_sources: { type: "number", description: "Max unique sources (3-8)" },
      },
      required: ["topic"],
    },
  },
  {
    name: "bitter_list_skills",
    description: "List all enabled skills available in Bitter AI.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "bitter_read_skill",
    description: "Read the full SKILL.md instructions for a Bitter AI skill by name or slug.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", description: "Skill name or slug" } },
      required: ["name"],
    },
  },
  {
    name: "bitter_get_status",
    description:
      "Inspect Bitter AI local runtime status: gateway URL, live available models, CDP browser context, preferences, data dir, and masked Search/Visual API key statuses.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "bitter_list_conversations",
    description: "List recent Bitter AI conversations mirrored locally in ~/.bitter-ai/sessions (offline, no Supabase OAuth required).",
    inputSchema: {
      type: "object",
      properties: { limit: { type: "number", description: "Max conversations to return (1-50, default 15)" } },
    },
  },
  {
    name: "bitter_get_conversation",
    description: "Read full messages, models used, plan steps, and tool summaries from a local Bitter AI conversation (pass 'latest' or a conversation ID).",
    inputSchema: {
      type: "object",
      properties: {
        conversation_id: { type: "string", description: "Conversation ID or 'latest' (default 'latest')" },
      },
    },
  },
  {
    name: "bitter_list_checkpoints",
    description: "List Bitter AI local file checkpoints (files created/edited by Bitter AI) for a workspace directory.",
    inputSchema: {
      type: "object",
      properties: { cwd: { type: "string", description: "Optional workspace path (defaults to Bitter AI active CWD)" } },
    },
  },
  {
    name: "bitter_get_memory",
    description: "Read Bitter AI local persistent memory (MEMORY.md, USER.md, global/workspace memory) and agent preferences.",
    inputSchema: {
      type: "object",
      properties: { workspace_key: { type: "string", description: "Optional workspace key/path for workspace memory" } },
    },
  },
  {
    name: "bitter_ocr_pdf",
    description: "Extract per-page editable text from any local PDF (including scanned/image-only PDFs) using PyMuPDF + Windows native WinRT OCR.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute or relative path to the PDF file" },
        max_pages: { type: "number", description: "Max pages to extract (1-50, default 30)" },
      },
      required: ["path"],
    },
  },
  {
    name: "bitter_pdf_to_pptx",
    description:
      "Convert any local PDF (including scanned / NotebookLM / Canva visual slide decks) into a visually-faithful, 100% text-editable PowerPoint (.pptx) using OpenCV glyph inpainting + native TextBoxes.",
    inputSchema: {
      type: "object",
      properties: {
        input_pdf: { type: "string", description: "Absolute or relative path to the input PDF" },
        output_pptx: { type: "string", description: "Absolute or relative path to the output .pptx file" },
        max_pages: { type: "number", description: "Optional max pages (1-60, default 30)" },
      },
      required: ["input_pdf", "output_pptx"],
    },
  },
  {
    name: "bitter_inspect_video",
    description: "Extract video metadata (duration, FPS, resolution) and evenly spaced timestamped JPEG keyframes from any local video (.mp4, .mov, .webm, .mkv, .avi) via OpenCV.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute or relative path to the local video file" },
        max_frames: { type: "number", description: "Max keyframes to sample (2-10, default 6)" },
      },
      required: ["path"],
    },
  },
  {
    name: "bitter_reverse_image_search",
    description: "Run Bitter AI's official public reverse image search (Google Lens via SerpAPI and/or TinEye API) on a public image URL or local image path.",
    inputSchema: {
      type: "object",
      properties: {
        image_url: { type: "string", description: "Public http(s):// image URL" },
        local_path: { type: "string", description: "Optional local image file path (for TinEye API)" },
        max_results: { type: "number", description: "Max matches (1-20, default 10)" },
      },
    },
  },
  {
    name: "bitter_send_prompt",
    description:
      "Send a prompt directly to Bitter AI's local /api/chat conversation engine, wait for completion, and return conversationId, modelUsed, response text, plan steps, and tools called. Enables local end-to-end testing & delegation from Antigravity to Bitter AI.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "User prompt to send to Bitter AI" },
        conversation_id: { type: "string", description: "Optional existing conversation UUID to continue (omit to start a new conversation)" },
        cwd: { type: "string", description: "Optional local workspace folder path for Bitter AI to work in" },
        model_preset: { type: "string", description: "Optional model preset or exact model ID (default 'balanced'; aliases: model, modelPreset)" },
        execution_mode: { type: "string", enum: ["auto", "plan"], description: "Execution mode: 'auto' (default) or 'plan' (read-only planning)" },
        cli_token: {
          type: "string",
          description: "Optional Bitter AI CLI token (btr_...); auto-discovered from ~/.bitter/config.json or ~/.bitter-ai/local-mcp-token.json when omitted",
        },
      },
      required: ["prompt"],
    },
  },
];
