import { NextResponse } from "next/server";
import { MODEL_PRESETS, pickSmartestModel } from "@/lib/models";
import { fetchLiveModels } from "@/lib/llm";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { warmActiveMcpServersInBackground } from "@/lib/mcp-client";

export async function GET() {
  if (isLocalDesktopRuntime()) {
    // Pre-warm configured MCP servers in background on app boot so chat turn 1 has 0ms MCP wait
    warmActiveMcpServersInBackground();
  }
  const { models, live } = await fetchLiveModels();
  const smartestModel = pickSmartestModel(models);
  return NextResponse.json({
    presets: Object.values(MODEL_PRESETS),
    models,
    live,
    smartestModel,
  });
}
