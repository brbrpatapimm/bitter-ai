import type OpenAI from "openai";

export const WEB_SEARCH_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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

export const SCRAPE_URL_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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

export const REVERSE_IMAGE_SEARCH_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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

export const CONVERT_PDF_TO_PPTX_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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

export const INSPECT_VIDEO_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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

export const PREVIEW_WEB_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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

export const GENERATE_IMAGE_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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

export const DEEP_RESEARCH_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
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
