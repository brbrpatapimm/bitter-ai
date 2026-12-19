import type OpenAI from "openai";

export function buildDesktopControlTools(): OpenAI.Chat.Completions.ChatCompletionTool[] {
  return [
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
  ];
}
