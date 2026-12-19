import { buildAgentTools } from "@/lib/chat/tool-definitions";
import { buildToolBridgeDirective } from "@/lib/cli-provider-compat";
import { formatMessagesToPrompt } from "@/lib/cli-provider-compat";
import { sanitizeAcpBridgePromptText } from "@/lib/cli-provider-compat";
import { extractFallbackToolCalls } from "@/lib/stream-guard";
import type { ArenaCase, ArenaWorkspace } from "../arena-types";

export function buildStreamBridgeCases({ tmpDataDir }: ArenaWorkspace): ArenaCase[] {
  return [
    {
      id: "AR-ACP-01",
      pillar: "ACP & Stream Bridge",
      name: "ACP sanitizer eliminates all 'native JSON' & 'without <tool_call>' contradictions",
      run: () => {
        const raw =
          "Active desktop & CLI tools (execute IMMEDIATELY via native JSON tool calls):\n1. Invoke native JSON tools directly without preamble or <tool_call>/<think> tags.\n2. Call declared tools via native JSON only — no raw `<tool_call>` text.";
        const clean = sanitizeAcpBridgePromptText(raw);
        return (
          !/native\s+JSON/i.test(clean) &&
          !/without\s+(?:preamble\s+or\s+)?`?<tool_call>`?/i.test(clean) &&
          clean.includes("<tool_call>")
        );
      },
    },
    {
      id: "AR-ACP-02",
      pillar: "ACP & Stream Bridge",
      name: "No-tool vision sub-calls inject NO_TOOLS_ACP_DIRECTIVE to prevent native CLI cancellation",
      run: () => {
        const prompt = formatMessagesToPrompt(
          [{ role: "user", content: [{ type: "text", text: "Read row 291 from this PNG." }] }],
          undefined
        );
        return prompt.includes("NEVER invoke any native CLI, shell, filesystem, or MCP tools");
      },
    },
    {
      id: "AR-ACP-03",
      pillar: "ACP & Stream Bridge",
      name: "XML entity decode fixes shell '2>&amp;1' while preserving HTML '&amp;' in write_file",
      run: () => {
        const cmd = extractFallbackToolCalls(
          "<tool_call><function=run_command><parameter=command>python a.py 2&gt;&amp;1</parameter></function></tool_call>"
        );
        const html = extractFallbackToolCalls(
          "<tool_call><function=write_file><parameter=path>a.html</parameter><parameter=content><p>A &amp; B</p></parameter></function></tool_call>"
        );
        return (
          JSON.parse(cmd[0]?.arguments || "{}").command === "python a.py 2>&1" &&
          JSON.parse(html[0]?.arguments || "{}").content === "<p>A &amp; B</p>"
        );
      },
    },
    {
      id: "AR-ACP-04",
      pillar: "ACP & Stream Bridge",
      name: "ACP XML tool bridge explicitly prohibits host search_web alongside native CLI tools",
      run: () => {
        const tools = buildAgentTools(true, tmpDataDir, false, [], "auto", false);
        const dir = buildToolBridgeDirective(tools);
        return dir.includes("search_web") && dir.includes("web_search");
      },
    },
  ];
}
