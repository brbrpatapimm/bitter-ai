import { classifyChatTurnIntent } from "@/lib/chat/intent-router";
import { extractFallbackToolCalls } from "@/lib/stream-guard";
import { normalizeToolCalls } from "@/lib/stream-guard";
import { ToolLoopBreaker } from "@/lib/bitter-guards";
import { getFirstTokenTimeoutMs } from "@/lib/model-failover";
import { isReasoningOrDeepThinkingModel } from "@/lib/model-failover";
import { isRateLimitOrRetryableError } from "@/lib/llm";
import type { ArenaCase } from "../arena-types";

export function buildEngineCases(): ArenaCase[] {
  return [
    {
      id: "AR-GOD-01",
      pillar: "ACP & Stream Bridge",
      name: "normalizeToolCalls preserves start_line/end_line on read_file & options on search_code/run_command",
      run: () => {
        const xml = [
          `<tool_call><function=read_file><parameter=path>C:\\proj\\compiler.mjs</parameter><parameter=start_line>401</parameter><parameter=end_line>800</parameter></function></tool_call>`,
          `<tool_call><function=view_file><parameter=filePath>C:\\proj\\vm.mjs</parameter><parameter=startLine>10</parameter><parameter=endLine>50</parameter></function></tool_call>`,
          `<tool_call><function=grep_search><parameter=pattern>compileFn</parameter><parameter=path>src</parameter><parameter=extension>.mjs</parameter><parameter=regex>true</parameter></function></tool_call>`,
        ].join("\n");
        const norm = normalizeToolCalls(extractFallbackToolCalls(xml));
        const a0 = JSON.parse(norm[0]?.arguments || "{}");
        const a1 = JSON.parse(norm[1]?.arguments || "{}");
        const a2 = JSON.parse(norm[2]?.arguments || "{}");
        return (
          norm.length === 3 &&
          a0.start_line === 401 &&
          a0.end_line === 800 &&
          a1.start_line === 10 &&
          a1.end_line === 50 &&
          norm[2]?.name === "search_code" &&
          a2.extension === ".mjs" &&
          a2.regex === true
        );
      },
    },
    {
      id: "AR-GOD-02",
      pillar: "Guardrails & State",
      name: "ToolLoopBreaker allows paginated read_file slices and resets read_file counts after edit_file",
      run: () => {
        const lb = new ToolLoopBreaker(3);
        const slices = [
          lb.checkAndRecord("read_file", JSON.stringify({ path: "compiler.mjs", start_line: 1, end_line: 400 }), "compiler.mjs"),
          lb.checkAndRecord("read_file", JSON.stringify({ path: "compiler.mjs", start_line: 401, end_line: 800 }), "compiler.mjs"),
          lb.checkAndRecord("read_file", JSON.stringify({ path: "compiler.mjs", start_line: 801, end_line: 1200 }), "compiler.mjs"),
          lb.checkAndRecord("read_file", JSON.stringify({ path: "compiler.mjs", start_line: 1201, end_line: 1600 }), "compiler.mjs"),
        ];
        // Re-reading exact same slice 3 times then editing should reset exact read_file count
        lb.checkAndRecord("read_file", JSON.stringify({ path: "compiler.mjs", start_line: 1, end_line: 100 }), "compiler.mjs");
        lb.checkAndRecord("read_file", JSON.stringify({ path: "compiler.mjs", start_line: 1, end_line: 100 }), "compiler.mjs");
        lb.checkAndRecord("read_file", JSON.stringify({ path: "compiler.mjs", start_line: 1, end_line: 100 }), "compiler.mjs");
        lb.checkAndRecord("edit_file", JSON.stringify({ path: "compiler.mjs", target: "a", replacement: "b" }), "compiler.mjs");
        const afterEditRead = lb.checkAndRecord(
          "read_file",
          JSON.stringify({ path: "compiler.mjs", start_line: 1, end_line: 100 }),
          "compiler.mjs"
        );
        return slices.every((s) => s.allowed) && afterEditRead.allowed;
      },
    },
    {
      id: "AR-GOD-03",
      pillar: "Boss Stress Hardening",
      name: "Reasoning/Antigravity models receive >=75s deep first-token timeout while fast models keep tight bounds",
      run: () => {
        const isHydrogen = isReasoningOrDeepThinkingModel("antigravity::gemini-4-hydrogen-high", false);
        const isClaudeThinking = isReasoningOrDeepThinkingModel("antigravity::claude-opus-4-6-thinking", true);
        const isFastNonReasoner = isReasoningOrDeepThinkingModel("groq::llama-3.3-70b-versatile", false);
        const tReasoningDeep = getFirstTokenTimeoutMs(0, true, false, isHydrogen);
        const tFast = getFirstTokenTimeoutMs(0, false, false, isFastNonReasoner);
        const tDesktop = getFirstTokenTimeoutMs(0, false, true, isHydrogen);
        return (
          isHydrogen &&
          isClaudeThinking &&
          !isFastNonReasoner &&
          tReasoningDeep >= 75_000 &&
          tFast === 8_000 &&
          tDesktop === 6_500
        );
      },
    },
    {
      id: "AR-GOD-04",
      pillar: "ACP & Stream Bridge",
      name: "XML parameter parser recovers consecutive unclosed <parameter=...> tags (dropped </parameter>)",
      run: () => {
        const brokenXml =
          `<tool_call><function=edit_file><parameter=path>C:\\proj\\index.html</parameter>` +
          `<parameter=replacement>  .toast { opacity: 1; }\n  </style>>` +
          `<parameter=target>  .toast { opacity: 0; }\n  </style>></tool_call>`;
        const calls = normalizeToolCalls(extractFallbackToolCalls(brokenXml));
        const parsed = JSON.parse(calls[0]?.arguments || "{}");
        return (
          calls.length === 1 &&
          calls[0]?.name === "edit_file" &&
          parsed.path === "C:\\proj\\index.html" &&
          typeof parsed.target === "string" &&
          parsed.target.includes(".toast { opacity: 0; }") &&
          parsed.target.trim().endsWith("</style>") &&
          typeof parsed.replacement === "string" &&
          parsed.replacement.includes(".toast { opacity: 1; }") &&
          !parsed.replacement.includes("<parameter=target>")
        );
      },
    },
    {
      id: "AR-GOD-05",
      pillar: "Boss Stress Hardening",
      name: "ACP session reset & transient Connection error classify as retryable for automatic recovery",
      run: () => {
        const r1 = isRateLimitOrRetryableError(new Error("Antigravity session reset"));
        const r2 = isRateLimitOrRetryableError(new Error("Connection error."));
        const r3 = isRateLimitOrRetryableError(new Error("Antigravity ACP exited with code 1"));
        return r1.retryable && r2.retryable && r3.retryable;
      },
    },
    {
      id: "AR-GOD-06",
      pillar: "Intent Routing",
      name: "Local coding prompt mentioning comparison operators ('perbandingan = != <=') routes to coding, not research",
      run: () => {
        const res = classifyChatTurnIntent({
          message:
            'Di subfolder "god-07-reactive-spreadsheet", bangun formula.mjs mendukung perbandingan = != < <= > >=, index.html, dan jalankan node --test.',
          historyRows: [],
          canUseLocalFs: true,
          isPlanMode: false,
          hasImageAttachments: false,
          hasAnyAttachments: false,
        });
        return res.turnMode === "coding" && !res.autoDeepResearch;
      },
    },
    {
      id: "AR-GOD-07",
      pillar: "ACP & Stream Bridge",
      name: "Batch edit_file handles PascalCase Target/Replacement keys and raw newlines inside long JSON string literals",
      run: () => {
        const xmlPascal = `<tool_call><function=edit_file><parameter=Path>C:\\proj\\ledger.mjs</parameter><parameter=edits>[{"Target":"const a = 1;","Replacement":"const a = 100n;"}]</parameter></function></tool_call>`;
        const xmlRawNl = `<tool_call><function=edit_file><parameter=path>C:\\proj\\service.mjs</parameter><parameter=edits>[{"target":"a();","replacement":"b({\n  ok: true\n});"}]</parameter></function></tool_call>`;
        const c1 = normalizeToolCalls(extractFallbackToolCalls(xmlPascal));
        const c2 = normalizeToolCalls(extractFallbackToolCalls(xmlRawNl));
        const a1 = JSON.parse(c1[0]?.arguments || "{}");
        const a2 = JSON.parse(c2[0]?.arguments || "{}");
        return (
          a1.path === "C:\\proj\\ledger.mjs" &&
          a1.edits?.[0]?.target === "const a = 1;" &&
          a1.edits?.[0]?.replacement === "const a = 100n;" &&
          a2.edits?.[0]?.target === "a();" &&
          a2.edits?.[0]?.replacement === "b({\n  ok: true\n});"
        );
      },
    },
  ];
}
