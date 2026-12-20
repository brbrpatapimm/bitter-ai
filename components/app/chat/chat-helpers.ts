import { diffLines } from "diff";
import type { SlashCommandItem } from "@/components/app/composer-autocomplete";

export function encodeSpacesInFileLinks(md: string): string {
  if (!md || !md.includes("file:///")) return md;
  return md.replace(/\]\((file:\/\/\/[^)\r\n]+)\)/g, (_, rawUrl: string) => {
    return `](${rawUrl.replace(/ /g, "%20")})`;
  });
}

export function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const secs = Math.max(0, Math.floor(diffMs / 1000));
  if (secs < 45) return "just now";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export function countDiffStats(
  original: string,
  proposed: string
): { added: number; removed: number; previewLines: Array<{ type: "add" | "del" | "ctx"; text: string }> } {
  let added = 0;
  let removed = 0;
  const previewLines: Array<{ type: "add" | "del" | "ctx"; text: string }> = [];

  for (const part of diffLines(original, proposed)) {
    const count = part.count ?? 0;
    if (part.added) added += count;
    if (part.removed) removed += count;

    if (previewLines.length < 14) {
      const rawLines = part.value.replace(/\n$/, "").split("\n");
      for (const line of rawLines) {
        if (previewLines.length >= 14) break;
        if (part.added) {
          previewLines.push({ type: "add", text: line });
        } else if (part.removed) {
          previewLines.push({ type: "del", text: line });
        } else if (previewLines.length > 0 && rawLines.length <= 3) {
          previewLines.push({ type: "ctx", text: line });
        }
      }
    }
  }
  return { added, removed, previewLines };
}

export function parseAskQuotedUserMessage(
  content: string
): { quote: string; body: string } | null {
  const normalized = content.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (!lines[0]?.trimStart().startsWith(">")) return null;

  const quoteLines: string[] = [];
  let idx = 0;
  while (idx < lines.length && lines[idx].trimStart().startsWith(">")) {
    quoteLines.push(lines[idx].replace(/^\s*>\s?/, ""));
    idx += 1;
  }
  const quote = quoteLines.join("\n").trim();
  if (!quote) return null;

  while (idx < lines.length && lines[idx].trim() === "") {
    idx += 1;
  }
  const body = lines.slice(idx).join("\n").trim();
  return { quote, body };
}

export function looksLikeCodeSnippet(text: string): boolean {
  return /(?:[A-Za-z]:\\|\/[a-z0-9._-]+\/|\$[a-z_]|python\s|npm\s|npx\s|git\s|const\s|function\s|import\s|\(\)|=>|--[a-z])/i.test(
    text
  );
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function filterSlashCommands(items: SlashCommandItem[], query: string): SlashCommandItem[] {
  const visible = items.filter(
    (item) => !(item.category === "skill" && item.command.toLowerCase().startsWith("learned-"))
  );
  if (!query) return visible.slice(0, 24);
  return visible
    .filter(
      (item) =>
        item.command.toLowerCase().includes(query) ||
        item.description.toLowerCase().includes(query)
    )
    .slice(0, 24);
}
