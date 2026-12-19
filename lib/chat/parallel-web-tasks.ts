import { isOneOf } from "@/lib/chat/tools/arguments";
import { runWebSearch, scrapeWebUrl, type VaneSearchSource } from "@/lib/web-tools";
import { generateVisualAsset } from "@/lib/web-preview";
import { callMcpServerTool } from "@/lib/mcp-client";
import { resolveLocalPath } from "@/lib/local-fs";

import type { ParallelToolInput } from "./parallel-tool-input";

export function scheduleWebSearch(context: ParallelToolInput) {
  const { c, cArgs, parallelTasks, preExecutedWebSearch } = context;
  const q = String(cArgs.query ?? "").trim();
  const maxResults =
    typeof cArgs.max_results === "number" ? cArgs.max_results : 8;
  const rawSrc = String(cArgs.source ?? "all").toLowerCase().trim();
  const vSrc: VaneSearchSource =
    isOneOf(rawSrc, ["web", "social", "academic", "discussions", "code", "news"])
      ? rawSrc
      : "all";
  parallelTasks.push(async () => {
    preExecutedWebSearch.set(c.id, await runWebSearch(q, maxResults, vSrc));
  });
}

export function scheduleScrapeUrl(context: ParallelToolInput) {
  const { c, cArgs, parallelTasks, preExecutedScrapeUrl } = context;
  const targetUrl = String(cArgs.url ?? "").trim();
  const rawMode = String(cArgs.mode ?? "markdown");
  const mode: "markdown" | "links" | "raw" | "structured" =
    isOneOf(rawMode, ["links", "raw", "structured"])
      ? rawMode
      : "markdown";
  parallelTasks.push(async () => {
    preExecutedScrapeUrl.set(c.id, await scrapeWebUrl(targetUrl, mode));
  });
}

export function scheduleGenerateImage(context: ParallelToolInput) {
  const { c, cArgs, parallelTasks, seenImageSavePaths, toolTurn, preExecutedGenerateImage } = context;
  const imgPrompt = String(cArgs.prompt ?? "").trim();
  const imgSavePath = typeof cArgs.save_path === "string" ? cArgs.save_path.trim() : "";
  const resolvedSaveKey = imgSavePath
    ? resolveLocalPath(imgSavePath, toolTurn.currentLocalCwd).toLowerCase()
    : `auto_${c.id}`;
  if (imgPrompt && !seenImageSavePaths.has(resolvedSaveKey)) {
    seenImageSavePaths.add(resolvedSaveKey);
    const aspectRatio =
      isOneOf(cArgs.aspect_ratio, ["16:9", "4:3", "1:1", "3:4", "9:16"])
        ? cArgs.aspect_ratio
        : "16:9";
    const style =
      isOneOf(cArgs.style, ["editorial", "monochrome", "minimal", "photorealistic", "illustration"])
        ? cArgs.style
        : undefined;
    const embedDataUrl = Boolean(cArgs.embed_data_url);
    parallelTasks.push(async () => {
      preExecutedGenerateImage.set(
        c.id,
        await generateVisualAsset({
          prompt: imgPrompt,
          cwd: toolTurn.currentLocalCwd,
          savePath: imgSavePath || undefined,
          aspectRatio,
          style,
          embedDataUrl,
        })
      );
    });
  }
}

export function scheduleMcp(context: ParallelToolInput) {
  const { c, cArgs, parallelTasks, mcpBindingMap, preExecutedMcp } = context;
  const binding = mcpBindingMap.get(c.name)!;
  parallelTasks.push(async () => {
    preExecutedMcp.set(
      c.id,
      await callMcpServerTool(
        binding.server,
        binding.tool.name,
        cArgs,
        binding.tool.inputSchema
      )
    );
  });
}
