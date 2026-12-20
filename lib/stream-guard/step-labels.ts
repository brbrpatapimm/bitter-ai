import { redactSecrets } from "@/lib/secret-mask";
import type { NormalizedPlanStep } from "./types";

/**
 * Normalizes a committed step list from `update_plan`:
 * - Strips accidental step prefixes ("Step 1:", "1.", "0.1 ", "[P0] ")
 * - Validates statuses including "skipped"
 * - Deduplicates consecutive identical titles and caps at 12 steps
 */
export function normalizeCommittedPlanSteps(
  rawSteps: unknown[],
  forcePending = false
): NormalizedPlanStep[] {
  const out: NormalizedPlanStep[] = [];
  for (const item of rawSteps.slice(0, 12)) {
    const rec = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const rawTitle = String(rec.title ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(
        /^(?:(?:\[)?(?:step|fase|phase|tahap|task)\s*\d+[a-z]?(?:\])?\s*[:.\-–—]\s*|\d+(?:\.\d+)*\s*[.):\-–—]\s*|\[?P[0-3]\]?\s*[:.\-–—]?\s*)/i,
        ""
      )
      .trim();
    if (!rawTitle) continue;
    const title = rawTitle.length > 110 ? `${rawTitle.slice(0, 107).trimEnd()}...` : rawTitle;
    const st = String(rec.status ?? "pending").trim().toLowerCase();
    const status: NormalizedPlanStep["status"] = forcePending
      ? "pending"
      : st === "done" || st === "in_progress" || st === "skipped" || st === "failed"
        ? st
        : "pending";
    const prev = out[out.length - 1];
    if (prev && prev.title.toLowerCase() === title.toLowerCase()) {
      prev.status = status;
      continue;
    }
    out.push({ title, status });
  }
  return out;
}

function shortFile(raw: unknown): string {
  const s = String(raw ?? "").trim();
  if (!s) return "file";
  const base = s.split(/[\\/]/).filter(Boolean).pop() || s;
  return base.length > 32 ? `${base.slice(0, 29)}...` : base;
}

function clip(raw: unknown, max = 34): string {
  const s = redactSecrets(String(raw ?? "").trim().replace(/\s+/g, " "));
  return s.length > max ? `${s.slice(0, max - 3)}...` : s;
}

type AutoStep = { groupKey: string; title: string };
type StepFormatter = (args: Record<string, unknown>) => AutoStep;

const CONTROL_APP_ACTION_FORMATTERS: Record<string, (args: Record<string, unknown>, appLabel: string) => AutoStep> = {
  list_apps: (args) => ({
    groupKey: "app_list",
    title: args.search ? `Find installed apps matching "${clip(args.search, 22)}"` : "List installed & running apps",
  }),
  list_tabs: (_, appLabel) => ({ groupKey: "browser_tabs", title: `List open ${appLabel} tabs` }),
  enable_browser_cdp: (_, appLabel) => ({
    groupKey: "browser_cdp_enable",
    title: `Enable Background Control for ${appLabel}`,
  }),
  search_youtube: (args) => ({
    groupKey: `yt_search:${clip(args.query || args.text, 18)}`,
    title: `Search YouTube for "${clip(args.query || args.text, 24)}"`,
  }),
  navigate_url: (args, appLabel) => ({
    groupKey: `nav:${clip(args.url || args.target, 20)}`,
    title: `Navigate ${appLabel} to ${clip(args.url || args.target, 26)}`,
  }),
  media: (args, appLabel) => ({
    groupKey: `app_media:${appLabel}`,
    title: `Media ${String(args.media_action || "play_pause")} on ${appLabel}`,
  }),
  batch: (args, appLabel) => {
    const count = Array.isArray(args.steps) ? args.steps.length : 0;
    return {
      groupKey: `app_batch:${appLabel}`,
      title: count > 0 ? `Run ${count} browser steps in ${appLabel}` : `Run browser batch in ${appLabel}`,
    };
  },
  eval_js: (_, appLabel) => ({ groupKey: `app_eval:${appLabel}`, title: `Run DOM automation in ${appLabel}` }),
  whatsapp_send: (args) => ({
    groupKey: `wa_send:${clip(args.contact, 20)}`,
    title: args.contact ? `Send WhatsApp message to ${clip(args.contact, 22)}` : "Send WhatsApp Web message",
  }),
  google_forms_build: (args) => {
    const count = Array.isArray(args.questions) ? args.questions.length : 0;
    return {
      groupKey: "gforms_build",
      title: count > 0 ? `Build Google Form (${count} questions)` : "Update Google Form in browser",
    };
  },
  check_page_health: () => ({ groupKey: "page_health", title: "Verify live web preview health" }),
};

function formatControlAppStep(args: Record<string, unknown>): AutoStep {
  const appLabel = args.app ? clip(args.app, 20) : "desktop app";
  const act = String(args.action || "control");
  const mapped = CONTROL_APP_ACTION_FORMATTERS[act];
  if (mapped) return mapped(args, appLabel);
  if (act === "click_element" && args.element_name) {
    return { groupKey: `app_click:${clip(args.element_name, 16)}`, title: `Click "${clip(args.element_name, 22)}" in ${appLabel}` };
  }
  if (act === "launch" && args.target) {
    return { groupKey: `app_launch:${clip(args.target, 16)}`, title: `Launch ${clip(args.target, 26)}` };
  }
  return { groupKey: `app_ctrl:${appLabel}:${act}`, title: `Control ${appLabel} (${act})` };
}

function formatDevServerStep(args: Record<string, unknown>): AutoStep {
  const act = String(args.action ?? "start");
  if (act === "stop") return { groupKey: "dev_server", title: "Stop background dev server" };
  if (act === "logs" || act === "status" || act === "list") {
    return { groupKey: "dev_server", title: "Inspect dev server status/logs" };
  }
  return {
    groupKey: "dev_server",
    title: args.command ? `Start dev server (${clip(args.command, 28)})` : "Start background dev server",
  };
}

const TOOL_STEP_FORMATTERS: Record<string, StepFormatter> = {
  list_files: (a) => ({
    groupKey: "inspect_files",
    title: a.path ? `Inspect folder ${shortFile(a.path)}` : "Inspect workspace directory",
  }),
  read_file: (a) => ({ groupKey: "read_files", title: `Read ${shortFile(a.path)}` }),
  search_code: (a) => ({
    groupKey: "search_code",
    title: a.query ? `Search codebase for "${clip(a.query, 28)}"` : "Search codebase",
  }),
  find_symbol: (a) => ({
    groupKey: "find_symbol",
    title: a.symbol ? `Locate symbol ${clip(a.symbol, 28)}` : "Find symbol references",
  }),
  get_dependency_graph: (a) => ({
    groupKey: "dep_graph",
    title: a.focus_file ? `Analyze dependencies of ${shortFile(a.focus_file)}` : "Analyze codebase dependency graph",
  }),
  edit_file: (a) => ({ groupKey: `edit:${shortFile(a.path)}`, title: `Edit ${shortFile(a.path)}` }),
  write_file: (a) => ({ groupKey: `write:${shortFile(a.path)}`, title: `Write ${shortFile(a.path)}` }),
  run_verification: (a) => ({ groupKey: "verify", title: `Verify project (${String(a.kind || "auto")})` }),
  git_inspect: (a) => ({ groupKey: "git_inspect", title: `Inspect Git ${String(a.mode || "status")}` }),
  repo_map: (a) => ({
    groupKey: "repo_map",
    title: a.focus_query
      ? `Map repo (${clip(a.focus_query, 24)})`
      : a.subpath
        ? `Map repo (${clip(a.subpath, 24)})`
        : "Map repository architecture",
  }),
  find_callers: (a) => ({
    groupKey: `callers:${clip(a.symbol, 22)}`,
    title: a.symbol ? `Find callers of ${clip(a.symbol, 26)}` : "Find symbol callers",
  }),
  read_symbol: (a) => ({
    groupKey: `sym:${clip(a.symbol, 22)}`,
    title: a.symbol ? `Read symbol ${clip(a.symbol, 26)}` : "Read symbol source",
  }),
  lsp_query: (a) => ({
    groupKey: `lsp:${String(a.action || "query")}`,
    title: a.symbol ? `LSP ${String(a.action || "query")} (${clip(a.symbol, 22)})` : `LSP ${String(a.action || "query")}`,
  }),
  semantic_code_search: (a) => ({
    groupKey: "semantic_search",
    title: a.query ? `Semantic search "${clip(a.query, 26)}"` : "Semantic codebase search",
  }),
  git_action: (a) => ({
    groupKey: `git_${String(a.action || "action")}`,
    title: `Run Git ${String(a.action || "action")}`,
  }),
  run_command: (a) => ({
    groupKey: `cmd:${clip(a.command, 20)}`,
    title: a.command ? `Run "${clip(a.command, 34)}"` : "Run terminal command",
  }),
  web_search: (a) => ({
    groupKey: "web_search",
    title: a.query ? `Search web for "${clip(a.query, 28)}"` : "Search the web",
  }),
  deep_research: (a) => ({
    groupKey: "deep_research",
    title: a.topic ? `Deep research: "${clip(a.topic, 28)}"` : "Run multi-source deep research",
  }),
  schedule_automation: (a) => ({
    groupKey: "schedule_automation",
    title: a.name ? `Schedule routine "${clip(a.name, 26)}"` : "Schedule background automation",
  }),
  scrape_url: (a) => ({
    groupKey: "scrape_url",
    title: a.url ? `Read webpage ${clip(a.url, 32)}` : "Read webpage",
  }),
  reverse_image_search: (a) => ({
    groupKey: "reverse_image_search",
    title: a.image_url ? `Reverse image search ${clip(a.image_url, 26)}` : "Reverse image search (public web)",
  }),
  convert_pdf_to_editable_pptx: (a) => ({
    groupKey: "convert_pdf_to_editable_pptx",
    title: a.output_pptx
      ? `Convert PDF to editable PPTX (${shortFile(a.output_pptx)})`
      : "Convert PDF to visual-preserving editable PPTX",
  }),
  inspect_video: (a) => ({
    groupKey: "inspect_video",
    title: a.path ? `Watch video ${shortFile(a.path)}` : "Inspect video frames",
  }),
  preview_web: (a) => ({
    groupKey: "preview_web",
    title: a.target ? `Preview ${shortFile(a.target)} (desktop + mobile)` : "Preview rendered webpage",
  }),
  generate_image: (a) => ({
    groupKey: "generate_image",
    title: a.save_path ? `Generate visual ${shortFile(a.save_path)}` : "Generate visual asset",
  }),
  manage_dev_server: formatDevServerStep,
  capture_screenshot: (a) => ({
    groupKey: "screenshot",
    title: a.app ? `Capture ${clip(a.app, 24)} window` : "Capture desktop screen",
  }),
  compare_screenshots: () => ({ groupKey: "visual_diff", title: "Compare Before/After visual diff" }),
  inspect_image: (a) => ({ groupKey: "inspect_image", title: `Analyze image ${shortFile(a.path)}` }),
  get_screen_activity: () => ({ groupKey: "screen_activity", title: "Inspect active desktop windows" }),
  inspect_app_ui: (a) => ({
    groupKey: `app_ui:${clip(a.app, 18)}`,
    title: a.app ? `Inspect ${clip(a.app, 22)} UI` : "Inspect desktop app UI",
  }),
  control_app: formatControlAppStep,
  spawn_subagents: () => ({ groupKey: "subagents", title: "Run parallel sub-agents" }),
  solve_with_tournament: () => ({ groupKey: "tournament", title: "Run multi-model Git-worktree tournament" }),
  read_skill: (a) => ({
    groupKey: "read_skill",
    title: a.name ? `Load skill ${clip(a.name, 26)}` : "Load skill instructions",
  }),
};

/**
 * Produces a concise, human-readable Antigravity-style checklist label for any tool call.
 */
export function formatAutoStepForTool(toolName: string, args: Record<string, unknown>): AutoStep {
  const formatter = TOOL_STEP_FORMATTERS[toolName];
  if (formatter) return formatter(args);
  if (toolName.startsWith("mcp__")) {
    const clean = toolName.replace(/^mcp__/, "").replace(/__/g, " / ");
    return { groupKey: `mcp:${clean}`, title: `Call MCP ${clip(clean, 32)}` };
  }
  return { groupKey: toolName, title: `Execute ${clip(toolName, 30)}` };
}
