import { buildIntentCases } from "./arena/intent-cases";
import { buildGuardsCases } from "./arena/guards-cases";
import { buildStreamBridgeCases } from "./arena/stream-bridge-cases";
import { buildMemoryCases } from "./arena/memory-cases";
import { buildLearningCases } from "./arena/learning-cases";
import { buildStressCases } from "./arena/stress-cases";
import { buildTracesCases } from "./arena/traces-cases";
import { buildEngineCases } from "./arena/engine-cases";
import { buildGatewayAndToolsCases } from "./arena/gateway-and-tools-cases";
import { buildCodeIntelligenceCases } from "./arena/code-intelligence-cases";
import { buildContextCompactionCases } from "./arena/context-compaction-cases";
import { buildRepoLearningCases } from "./arena/repo-learning-cases";
import { buildRuntimeGuardsCases } from "./arena/runtime-guards-cases";
import { buildProviderRoutingCases } from "./arena/provider-routing-cases";
import { buildProviderRuntimeCases } from "./arena/provider-runtime-cases";
import { buildSwebenchCases } from "./arena/swebench-cases";
import { buildWorkspaceVerificationCases } from "./arena/workspace-verification-cases";
import { buildProjectAnalysisCases } from "./arena/project-analysis-cases";
import { buildAutomationCases } from "./arena/automation-cases";
import { buildWorkspaceToolsCases } from "./arena/workspace-tools-cases";
import { buildContinuedSessionsCases } from "./arena/continued-sessions-cases";
import { runWebSearch } from "@/lib/web-tools";
import type { ArenaCase, ArenaWorkspace } from "./arena-types";

export function buildArenaCases(workspace: ArenaWorkspace, isLiveMode: boolean): ArenaCase[] {
  const cases: ArenaCase[] = [
    ...buildIntentCases(),
    ...buildGuardsCases(workspace),
    ...buildStreamBridgeCases(workspace),
    ...buildMemoryCases(workspace),
    ...buildLearningCases(workspace),
    ...buildStressCases(workspace),
    ...buildTracesCases(workspace),
    ...buildEngineCases(),
    ...buildGatewayAndToolsCases(workspace),
    ...buildCodeIntelligenceCases(workspace),
    ...buildContextCompactionCases(workspace),
    ...buildRepoLearningCases(workspace),
    ...buildRuntimeGuardsCases(workspace),
    ...buildProviderRoutingCases(workspace),
    ...buildProviderRuntimeCases(workspace),
    ...buildSwebenchCases(workspace),
    ...buildWorkspaceVerificationCases(workspace),
    ...buildProjectAnalysisCases(workspace),
    ...buildAutomationCases(workspace),
    ...buildWorkspaceToolsCases(workspace),
    ...buildContinuedSessionsCases(),
  ];
  if (isLiveMode) {
    cases.push({
      id: "AR-LIVE-01",
      pillar: "Boss Stress Hardening",
      name: "[LIVE] Keyless Parallel + Keenable web search returns real Indonesian & English results",
      run: async () => {
        const [r1, r2] = await Promise.all([
          runWebSearch("SMAN 1 Padang kelulusan 2024", 5, "all"),
          runWebSearch("Next.js 15 release notes", 5, "all"),
        ]);
        return r1.results.length >= 3 && r2.results.length >= 3;
      },
    });
  }
  return cases;
}
