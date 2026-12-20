import "server-only";
import type { InstalledSkill } from "./types";

const BLOCK_SCALAR_MARKERS = new Set([">", ">-", ">+", "|", "|+", "|-"]);

function foldScalarLines(cont: string[]): string {
  let result = "";
  for (const item of cont) {
    if (item === "\n\n") {
      result = result.trimEnd() + "\n\n";
    } else {
      if (result && !result.endsWith("\n\n")) result += " ";
      result += item;
    }
  }
  return result.trim();
}

function parseYamlBlockScalar(fmLines: string[], startIndex: number, marker: string): string {
  const isFolded = marker.startsWith(">");
  const keepTrailingNewline = marker === "|+" || marker === ">+";
  const cont: string[] = [];

  for (let j = startIndex + 1; j < fmLines.length; j++) {
    const line = fmLines[j];
    if (/^\s+/.test(line)) {
      cont.push(isFolded ? line.trim() : line.replace(/^\s+/, ""));
    } else if (line.trim() === "") {
      if (cont.length > 0) cont.push(isFolded ? "\n\n" : "");
    } else {
      break;
    }
  }

  if (isFolded) return foldScalarLines(cont);
  const literal = keepTrailingNewline ? cont.join("\n") + "\n" : cont.join("\n");
  return keepTrailingNewline ? literal : literal.replace(/\n$/, "");
}

function extractFrontmatterDescription(fm: string): string {
  const fmLines = fm.split("\n");
  for (let i = 0; i < fmLines.length; i++) {
    const dm = /^description:\s*(.*)$/i.exec(fmLines[i]);
    if (!dm) continue;
    const inlineVal = dm[1].trim();
    if (BLOCK_SCALAR_MARKERS.has(inlineVal)) {
      return parseYamlBlockScalar(fmLines, i, inlineVal);
    }
    return inlineVal.replace(/^["']|["']$/g, "");
  }
  return "";
}

export function parseSkillMarkdown(raw: string, fallbackSlug: string): {
  name: string;
  description: string;
  body: string;
} {
  const normalized = raw.replace(/\r\n/g, "\n");
  let name = fallbackSlug;
  let description = "";
  let body = normalized;

  if (normalized.startsWith("---\n")) {
    const endIdx = normalized.indexOf("\n---", 4);
    if (endIdx !== -1) {
      const fm = normalized.slice(4, endIdx);
      body = normalized.slice(endIdx + 4).trim();
      const nameMatch = /^name:\s*(.+)$/im.exec(fm);
      if (nameMatch) name = nameMatch[1].trim().replace(/^["']|["']$/g, "");
      description = extractFrontmatterDescription(fm);
    }
  }

  if (!description) {
    const firstPara = body
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.length > 0 && !l.startsWith("#") && !l.startsWith("```"));
    description = (firstPara || "Custom agent skill instructions.").slice(0, 220);
  }

  return { name, description, body: normalized };
}

/**
 * Detects accidental GitHub README install stubs saved as `SKILL.md` (e.g. `npx <pkg> install`
 * docs with no agent instructions) so they don't consume auto-triggered skill slots.
 */
export function isReadmeInstallStubSkill(skill: InstalledSkill): boolean {
  const head = (skill.content || "").trim().slice(0, 1400);
  if (!head) return true;
  const hasFrontmatter = /^---\r?\n[\s\S]*?\r?\n---/.test(head);
  if (hasFrontmatter) return false;
  return (
    /\bnpx\s+[a-z0-9@/_.-]+(?:@latest)?\s+(?:install|create)\b/i.test(head) ||
    /shields\.io\/badge/i.test(head)
  );
}
