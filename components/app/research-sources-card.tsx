"use client";

import * as React from "react";
import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Download,
  FileText,
  Globe,
  Printer,
  Sparkles,
} from "lucide-react";
import type { ResearchSourcesItem } from "@/lib/types";

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildExportMarkdown(item: ResearchSourcesItem, reportBody?: string): string {
  const lines: string[] = [
    `# Deep Research: ${item.topic}`,
    ``,
    `- **Sources analyzed**: ${item.sources.length}${item.localDocsCount ? ` (${item.localDocsCount} local)` : ""}`,
    `- **Queries run**: ${item.queriesRun.length}${item.depth ? ` (Depth ${item.depth})` : ""}`,
    `- **Generated**: ${new Date().toISOString()}`,
    ``,
  ];

  if (reportBody?.trim()) {
    lines.push(reportBody.trim(), ``);
  }

  lines.push(`## References`, ``);
  for (const src of item.sources) {
    lines.push(`- [${src.index}] [${src.title}](${src.url}) — *${src.domain}*`);
  }
  return lines.join("\n") + "\n";
}

export function ResearchSourcesCard({
  item,
  reportMarkdown,
  onSelectFollowUp,
}: {
  item: ResearchSourcesItem;
  reportMarkdown?: string;
  onSelectFollowUp?: (question: string) => void;
}) {
  const [showQueries, setShowQueries] = React.useState(false);
  const modeLabel =
    item.mode === "speed"
      ? "Vane Speed"
      : item.mode === "balanced"
        ? "Vane Balanced"
        : item.mode === "quality"
          ? "Vane Quality"
          : null;

  const handleDownloadMd = () => {
    const md = buildExportMarkdown(item, reportMarkdown);
    const slug = item.topic
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `bitter-research-${slug || "report"}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handlePrintPdf = () => {
    const win = window.open("", "_blank", "width=920,height=720");
    if (!win) return;
    const refsHtml = item.sources
      .map(
        (s) =>
          `<li><strong>[${s.index}]</strong> <a href="${escapeHtml(s.url)}">${escapeHtml(s.title)}</a> <span style="color:#666">(${escapeHtml(s.domain)})</span></li>`
      )
      .join("");
    const bodyHtml = escapeHtml(reportMarkdown?.trim() || "(Report still streaming)").replace(
      /\n/g,
      "<br/>"
    );
    win.document.write(`<!doctype html><html><head><meta charset="utf-8"/><title>${escapeHtml(
      `Deep Research — ${item.topic}`
    )}</title><style>
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif; color: #111; max-width: 780px; margin: 32px auto; padding: 0 20px; line-height: 1.6; font-size: 13.5px; }
      h1 { font-size: 20px; margin-bottom: 6px; }
      .meta { color: #555; font-size: 12px; margin-bottom: 20px; padding-bottom: 12px; border-bottom: 1px solid #e5e5e5; }
      .body { white-space: pre-wrap; margin-bottom: 24px; }
      h2 { font-size: 15px; border-top: 1px solid #e5e5e5; padding-top: 14px; }
      ul { padding-left: 18px; }
      li { margin-bottom: 6px; }
      a { color: #2563eb; text-decoration: none; }
    </style></head><body>
      <h1>${escapeHtml(item.topic)}</h1>
      <div class="meta">Bitter Deep Research · ${item.sources.length} sources · ${item.queriesRun.length} queries${
      item.depth ? ` · Depth ${item.depth}` : ""
    }</div>
      <div class="body">${bodyHtml}</div>
      <h2>References</h2>
      <ul>${refsHtml}</ul>
    </body></html>`);
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 250);
  };

  return (
    <div className="space-y-2.5 rounded-xl border border-border bg-card/70 px-3.5 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <div className="flex flex-wrap items-center gap-1.5">
          <Globe className="size-3.5 text-blue-500 dark:text-[#60A5FA]" />
          <span className="font-medium text-foreground">
            {item.mode === "speed" || item.mode === "balanced"
              ? `Vane Search · ${item.sources.length} Sources`
              : `Deep Research · ${item.sources.length} Sources`}
          </span>
          {modeLabel && (
            <span className="rounded-sm border border-violet-500/25 bg-violet-500/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-violet-600 dark:text-violet-300">
              {modeLabel}
            </span>
          )}
          {item.focusSources &&
            item.focusSources
              .filter((s) => s !== "web")
              .slice(0, 3)
              .map((src) => (
                <span
                  key={`${item.id}_focus_${src}`}
                  className="rounded-sm border border-border bg-secondary/70 px-1.5 py-0.5 font-mono text-[10px] capitalize text-muted-foreground"
                >
                  {src}
                </span>
              ))}
          {item.depth && item.depth > 1 && (
            <span className="rounded-sm border border-blue-500/25 bg-blue-500/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-blue-600 dark:text-[#60A5FA]">
              Depth {item.depth}
            </span>
          )}
          {typeof item.localDocsCount === "number" && item.localDocsCount > 0 && (
            <span className="rounded-sm border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
              +{item.localDocsCount} local
            </span>
          )}
          {item.queriesRun.length > 0 && (
            <button
              type="button"
              onClick={() => setShowQueries((v) => !v)}
              className="inline-flex items-center gap-0.5 rounded-sm px-1 py-0.5 font-mono text-[10px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            >
              {showQueries ? (
                <ChevronDown className="size-3" />
              ) : (
                <ChevronRight className="size-3" />
              )}
              <span>{item.queriesRun.length} queries</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {typeof item.durationMs === "number" && (
            <span className="font-mono text-[10px] tabular-nums">
              {(item.durationMs / 1000).toFixed(1)}s
            </span>
          )}
          {reportMarkdown && reportMarkdown.trim().length > 40 && (
            <>
              <button
                type="button"
                onClick={handleDownloadMd}
                title="Export full research report as Markdown (.md)"
                className="inline-flex items-center gap-1 rounded-md border border-border bg-background/80 px-1.5 py-0.5 text-[10.5px] font-medium text-foreground transition-colors hover:bg-secondary"
              >
                <Download className="size-3" />
                <span>.md</span>
              </button>
              <button
                type="button"
                onClick={handlePrintPdf}
                title="Print / Save research report as PDF"
                className="inline-flex items-center gap-1 rounded-md border border-border bg-background/80 px-1.5 py-0.5 text-[10.5px] font-medium text-foreground transition-colors hover:bg-secondary"
              >
                <Printer className="size-3" />
                <span>PDF</span>
              </button>
            </>
          )}
        </div>
      </div>

      {showQueries && item.queriesRun.length > 0 && (
        <div className="flex flex-wrap gap-1.5 border-t border-border/60 pt-2">
          {item.queriesRun.map((q, idx) => (
            <span
              key={`${item.id}_q_${idx}`}
              className="rounded-md border border-border/80 bg-background/70 px-2 py-0.5 font-mono text-[10.5px] text-amber-700 dark:text-[#E5B567]"
            >
              {idx + 1}. {q}
            </span>
          ))}
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        {item.sources.map((src) => {
          const isLocal = src.sourceType === "local";
          return (
            <a
              key={`${item.id}_${src.index}`}
              href={src.url}
              target={isLocal ? undefined : "_blank"}
              rel={isLocal ? undefined : "noreferrer"}
              title={`${src.title} — ${src.url}`}
              className="inline-flex max-w-[235px] items-center gap-1.5 rounded-lg border border-border bg-background px-2 py-1 text-[11px] text-foreground transition-colors hover:border-control-border-hover hover:bg-secondary/60"
            >
              {isLocal ? (
                <FileText className="size-3 shrink-0 text-emerald-500 dark:text-emerald-400" />
              ) : (
                <span className="font-mono text-[10px] font-medium text-blue-600 dark:text-[#60A5FA]">
                  [{src.index}]
                </span>
              )}
              <span className="truncate font-medium">{src.domain}</span>
            </a>
          );
        })}
      </div>

      {onSelectFollowUp &&
        item.followUpQuestions &&
        item.followUpQuestions.length > 0 && (
          <div className="space-y-1.5 border-t border-border/60 pt-2">
            <div className="flex items-center gap-1 text-[10.5px] font-medium text-muted-foreground">
              <Sparkles className="size-3 text-violet-500 dark:text-violet-400" />
              <span>Related follow-ups</span>
            </div>
            <div className="flex flex-col gap-1">
              {item.followUpQuestions.slice(0, 3).map((q) => (
                <button
                  key={`${item.id}_fu_${q}`}
                  type="button"
                  onClick={() => onSelectFollowUp(q)}
                  className="group flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-background/60 px-2.5 py-1.5 text-left text-[11.5px] text-muted-foreground transition-colors hover:border-control-border-hover hover:bg-secondary/60 hover:text-foreground"
                >
                  <span className="line-clamp-1">{q}</span>
                  <ArrowUpRight className="size-3 shrink-0 opacity-50 transition-opacity group-hover:opacity-100" />
                </button>
              ))}
            </div>
          </div>
        )}
    </div>
  );
}
