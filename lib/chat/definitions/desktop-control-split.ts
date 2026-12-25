import type OpenAI from "openai";
import { z } from "zod";

export const ControlBrowserSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list_tabs"), app: z.string().optional(), tab_match: z.string().optional() }),
  z.object({ action: z.literal("enable_browser_cdp"), app: z.string().optional() }),
  z.object({ action: z.literal("navigate_url"), url: z.string().url(), open_new_tab: z.boolean().optional(), app: z.string().optional(), tab_match: z.string().optional() }),
  z.object({ action: z.literal("search_youtube"), query: z.string().min(1), autoplay: z.boolean().optional(), app: z.string().optional() }),
  z.object({ action: z.literal("extract_page"), extract_mode: z.enum(["auto", "article", "tables", "items", "forms", "links"]).optional(), app: z.string().optional(), tab_match: z.string().optional() }),
  z.object({ action: z.literal("check_page_health"), app: z.string().optional(), tab_match: z.string().optional() }),
  z.object({ action: z.literal("eval_js"), script: z.string().min(1), app: z.string().optional(), tab_match: z.string().optional() }),
  z.object({ action: z.literal("batch"), steps: z.array(z.record(z.unknown())).min(1).max(30), app: z.string().optional(), tab_match: z.string().optional() }),
]);

export const ControlWindowSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list_apps"), search: z.string().optional() }),
  z.object({ action: z.literal("launch"), target: z.string().min(1), app: z.string().optional() }),
  z.object({
    action: z.literal("window"),
    app: z.string().min(1),
    window_action: z.enum(["focus", "minimize", "maximize", "restore", "close"]),
    confirmed: z.boolean().optional(),
  }),
]);

export const ControlInputSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("click_element"), app: z.string().optional(), element_name: z.string().optional(), selector: z.string().optional(), tab_match: z.string().optional() }),
  z.object({ action: z.literal("mouse_position"), app: z.string().optional(), screen: z.boolean().optional() }),
  z.object({ action: z.literal("mouse_move"), x: z.number().optional(), y: z.number().optional(), x_pct: z.number().optional(), y_pct: z.number().optional(), duration_ms: z.number().optional(), app: z.string().optional(), screen: z.boolean().optional() }),
  z.object({ action: z.literal("mouse_click"), button: z.enum(["left", "right", "double", "triple", "middle"]).optional(), x: z.number().optional(), y: z.number().optional(), x_pct: z.number().optional(), y_pct: z.number().optional(), duration_ms: z.number().optional(), app: z.string().optional(), screen: z.boolean().optional() }),
  z.object({ action: z.literal("mouse_drag"), from_x: z.number().optional(), from_y: z.number().optional(), from_x_pct: z.number().optional(), from_y_pct: z.number().optional(), to_x: z.number().optional(), to_y: z.number().optional(), to_x_pct: z.number().optional(), to_y_pct: z.number().optional(), duration_ms: z.number().optional(), app: z.string().optional(), screen: z.boolean().optional() }),
  z.object({ action: z.literal("mouse_sequence"), mouse_steps: z.array(z.record(z.unknown())).min(1).max(12), app: z.string().optional(), screen: z.boolean().optional() }),
  z.object({ action: z.literal("type_text"), text: z.string(), element_name: z.string().optional(), selector: z.string().optional(), clear_first: z.boolean().optional(), press_enter: z.boolean().optional(), app: z.string().optional(), tab_match: z.string().optional() }),
  z.object({ action: z.literal("press_key"), keys: z.string().min(1), app: z.string().optional(), tab_match: z.string().optional() }),
  z.object({ action: z.literal("scroll"), direction: z.enum(["up", "down", "left", "right"]), amount: z.number().optional(), app: z.string().optional(), screen: z.boolean().optional() }),
]);

export const ControlMediaSchema = z.object({
  media_action: z.enum(["play", "pause", "play_pause", "next", "previous", "mute", "volume_up", "volume_down"]),
  app: z.string().optional(),
  tab_match: z.string().optional(),
});

export const SPLIT_DESKTOP_TOOL_SCHEMAS = {
  control_browser: ControlBrowserSchema,
  control_window: ControlWindowSchema,
  control_input: ControlInputSchema,
  control_media: ControlMediaSchema,
} as const;

export type SplitDesktopToolName = keyof typeof SPLIT_DESKTOP_TOOL_SCHEMAS;

export function buildSplitDesktopControlTools(): OpenAI.Chat.Completions.ChatCompletionTool[] {
  return [
    {
      type: "function",
      function: {
        name: "control_browser",
        description: "Control browser tabs, navigation, extraction, health checks, JS eval, or DOM batches over CDP.",
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["list_tabs", "enable_browser_cdp", "navigate_url", "search_youtube", "extract_page", "check_page_health", "eval_js", "batch"] },
            app: { type: "string" },
            tab_match: { type: "string" },
            url: { type: "string" },
            open_new_tab: { type: "boolean" },
            query: { type: "string" },
            autoplay: { type: "boolean" },
            extract_mode: { type: "string", enum: ["auto", "article", "tables", "items", "forms", "links"] },
            script: { type: "string" },
            steps: { type: "array", items: { type: "object" } },
          },
          required: ["action"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "control_window",
        description: "List running apps, launch an application/URL, or manage window state (focus, minimize, maximize, restore, close).",
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["list_apps", "launch", "window"] },
            app: { type: "string" },
            search: { type: "string" },
            target: { type: "string" },
            window_action: { type: "string", enum: ["focus", "minimize", "maximize", "restore", "close"] },
            confirmed: { type: "boolean" },
          },
          required: ["action"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "control_input",
        description: "Send mouse, click, drag, scroll, typing, or keyboard actions to a window or screen.",
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["click_element", "mouse_position", "mouse_move", "mouse_click", "mouse_drag", "mouse_sequence", "type_text", "press_key", "scroll"] },
            app: { type: "string" },
            tab_match: { type: "string" },
            screen: { type: "boolean" },
            element_name: { type: "string" },
            selector: { type: "string" },
            x: { type: "number" },
            y: { type: "number" },
            x_pct: { type: "number" },
            y_pct: { type: "number" },
            button: { type: "string", enum: ["left", "right", "double", "triple", "middle"] },
            direction: { type: "string", enum: ["up", "down", "left", "right"] },
            amount: { type: "number" },
            text: { type: "string" },
            clear_first: { type: "boolean" },
            press_enter: { type: "boolean" },
            keys: { type: "string" },
            mouse_steps: { type: "array", items: { type: "object" } },
          },
          required: ["action"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "control_media",
        description: "Control media playback and volume (play, pause, next, previous, mute, volume_up, volume_down).",
        parameters: {
          type: "object",
          properties: {
            media_action: { type: "string", enum: ["play", "pause", "play_pause", "next", "previous", "mute", "volume_up", "volume_down"] },
            app: { type: "string" },
            tab_match: { type: "string" },
          },
          required: ["media_action"],
        },
      },
    },
  ];
}

export function validateSplitDesktopToolArgs(
  toolName: SplitDesktopToolName,
  args: Record<string, unknown>
):
  | { ok: true; legacyArgs: Record<string, unknown> }
  | { ok: false; error: string; fieldHints: string[] } {
  const schema = SPLIT_DESKTOP_TOOL_SCHEMAS[toolName];
  const parsed = schema.safeParse(args);
  if (!parsed.success) {
    const fieldHints = parsed.error.issues.map((iss) => {
      const field = iss.path.join(".") || "args";
      return `${field}: ${iss.message}`;
    });
    return {
      ok: false,
      error: `Invalid arguments for ${toolName}: ${fieldHints.join("; ")}`,
      fieldHints,
    };
  }
  const validated = parsed.data as Record<string, unknown>;
  const legacyArgs =
    toolName === "control_media" ? { ...validated, action: "media" } : validated;
  return { ok: true, legacyArgs };
}
