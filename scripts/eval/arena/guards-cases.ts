import { buildAgentTools } from "@/lib/chat/tool-definitions";
import { getToolMetadata } from "@/lib/chat/tool-definitions";
import { evaluateNoToolHallucinationGuard } from "@/lib/chat/turn-state";
import { persistTurnTrace } from "@/lib/chat/turn-state";
import { readRecentTurnTraces } from "@/lib/chat/turn-state";
import { TurnTraceRecorder } from "@/lib/chat/turn-state";
import type { ArenaCase, ArenaWorkspace } from "../arena-types";

export function buildGuardsCases({ tmpDataDir }: ArenaWorkspace): ArenaCase[] {
  return [
    {
      id: "AR-GRD-01",
      pillar: "Guardrails & State",
      name: "No-tool hallucination guard preserves honest negative/clarification answers",
      run: () => {
        const res = evaluateNoToolHallucinationGuard({
          callsCount: 0,
          hadActionToolCall: false,
          alreadyTriggered: false,
          isPlanMode: false,
          isDesktopControlTurn: true,
          userMessage: "apakah kamu menemukan nomor whatsapp nya?",
          stepText: "**Tidak**, saya tidak menemukan nomor WhatsApp milik yang bersangkutan.",
        });
        return !res.trigger;
      },
    },
    {
      id: "AR-GRD-02",
      pillar: "Guardrails & State",
      name: "No-tool hallucination guard blocks bogus 'Selesai. 5 pesan terkirim' claims",
      run: () => {
        const res = evaluateNoToolHallucinationGuard({
          callsCount: 0,
          hadActionToolCall: false,
          alreadyTriggered: false,
          isPlanMode: false,
          isDesktopControlTurn: true,
          userMessage: "kirim 5 pesan ke budi di whatsapp",
          stepText: "Selesai. 5 pesan berhasil dikirim ke Budi.",
        });
        return res.trigger && res.reason === "false_completion_claim";
      },
    },
    {
      id: "AR-GRD-03",
      pillar: "Guardrails & State",
      name: "TurnTraceRecorder tracks recovered vs unrecovered errors & round-trips JSONL trace",
      run: () => {
        const rec = new TurnTraceRecorder({
          turnId: "arena-turn-1",
          conversationId: "arena-conv-1",
          workspaceScope: "workspace:arena",
          turnMode: "coding",
          userPrompt: "Fix TypeScript error in server.ts",
          modelPrimary: "antigravity::gemini-4-hydrogen-high",
        });
        rec.addSkills(["surgical-patch"]);
        rec.recordTool({ name: "run_command", ok: false, durationMs: 320, error: "TS2304 missing import" });
        rec.recordTool({ name: "edit_file", ok: true, durationMs: 45, target: "server.ts" });
        rec.recordTool({ name: "run_verification", ok: true, durationMs: 800 });
        rec.transition("done");
        const trace = rec.finalize({ outcome: "success", assistantChars: 620 });
        const saved = persistTurnTrace(trace, tmpDataDir);
        const recent = readRecentTurnTraces(5, tmpDataDir);
        return (
          Boolean(saved) &&
          trace.recoveredErrors === 1 &&
          trace.unrecoveredErrors === 0 &&
          recent.some((t) => t.turnId === "arena-turn-1")
        );
      },
    },
    {
      id: "AR-GRD-04",
      pillar: "Guardrails & State",
      name: "Plan mode strips mutating tools cleanly & getToolMetadata classifies readOnly/desktop/fs",
      run: () => {
        const planTools = buildAgentTools(true, tmpDataDir, true, [], "plan", true);
        const names = new Set(
          planTools.map((t) => (t.type === "function" ? t.function.name : ""))
        );
        const metaRead = getToolMetadata("read_file");
        const metaWrite = getToolMetadata("write_file");
        const metaCtrl = getToolMetadata("control_app");
        return (
          !names.has("write_file") &&
          !names.has("edit_file") &&
          !names.has("run_command") &&
          !names.has("control_app") &&
          names.has("read_file") &&
          metaRead.readOnly &&
          metaWrite.mutatesFiles &&
          metaCtrl.controlsDesktop
        );
      },
    },
  ];
}
