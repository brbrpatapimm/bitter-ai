import { extractFallbackToolCalls } from "@/lib/stream-guard";
import { normalizeToolCalls } from "@/lib/stream-guard";
import { isDeepResearchPrompt } from "@/lib/deep-research";
import { listAllSkills } from "@/lib/skills-store";
import { matchAutoTriggeredSkills } from "@/lib/skills-store";
import type { ArenaCase, ArenaWorkspace } from "../arena-types";

export function buildTracesCases({ tmpDataDir }: ArenaWorkspace): ArenaCase[] {
  return [
    {
      id: "AR-TRL-01",
      pillar: "ACP & Stream Bridge",
      name: "normalizeToolCalls preserves batch edit_file(path, edits=[...]) and normalizes old_string/new_string aliases",
      run: () => {
        const rawXml = `<tool_call><function=edit_file><parameter=path>C:\\proj\\index.html</parameter><parameter=edits>[{"old_string":"grid: 140px","new_string":"grid: 172px"},{"target":"foo","replacement":"bar"}]</parameter></function></tool_call>`;
        const norm = normalizeToolCalls(extractFallbackToolCalls(rawXml));
        const parsed = JSON.parse(norm[0]?.arguments || "{}");
        return (
          norm.length === 1 &&
          norm[0]?.name === "edit_file" &&
          Array.isArray(parsed.edits) &&
          parsed.edits.length === 2 &&
          parsed.edits[0]?.target === "grid: 140px" &&
          parsed.edits[0]?.replacement === "grid: 172px" &&
          parsed.edits[1]?.target === "foo"
        );
      },
    },
    {
      id: "AR-TRL-02",
      pillar: "Self-Learning & Skills",
      name: "Skill matcher never false-triggers animation-performance or windows-desktop-automation on research/coding prompts",
      run: () => {
        const skills = listAllSkills(tmpDataDir);
        const mResearch = matchAutoTriggeredSkills(
          "Riset cepat ke internet: 1. Kapan rilis Next.js 15? 2. Siapa Rektor UNP?",
          skills,
          3,
          "",
          { turnMode: "research" }
        ).map((s) => s.slug);
        const mWebCoding = matchAutoTriggeredSkills(
          "Di subfolder trial-1-tracker buat index.html Focus Dashboard lalu verifikasi preview_web tampilan desktop & mobile.",
          skills,
          3,
          "",
          { turnMode: "coding" }
        ).map((s) => s.slug);
        const mDesktop = matchAutoTriggeredSkills(
          "buka chrome dan klik tab google form",
          skills,
          3,
          "",
          { turnMode: "desktop" }
        ).map((s) => s.slug);
        return (
          !mResearch.includes("animation-performance") &&
          !mResearch.includes("windows-desktop-automation") &&
          !mWebCoding.includes("windows-desktop-automation") &&
          mDesktop.includes("windows-desktop-automation")
        );
      },
    },
    {
      id: "AR-TRL-03",
      pillar: "Intent Routing",
      name: "Permanent formatting/memory rules never launch 6-query deep_research even when mentioning 'laporan riset'",
      run: () => {
        const isPrefRule = isDeepResearchPrompt(
          "Bagus! Aturan permanen untuk semua laporan riset saya ke depan: selalu gunakan tabel ringkas 3 kolom dan jangan pernah pakai emoji di judul."
        );
        const isRealResearch = isDeepResearchPrompt(
          "Bandingkan SQLite FTS5 vs PostgreSQL pgvector untuk memori AI agent lokal terbaru 2026"
        );
        return !isPrefRule && isRealResearch;
      },
    },
  ];
}
