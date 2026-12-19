import type OpenAI from "openai";

export function buildDesktopCaptureTools(): OpenAI.Chat.Completions.ChatCompletionTool[] {
  return [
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
  ];
}

export function buildInspectImageTool(localCwd: string): OpenAI.Chat.Completions.ChatCompletionTool {
  return {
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
  };
}
