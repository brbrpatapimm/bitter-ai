import { NextResponse } from "next/server";
import { MODEL_PRESETS, pickSmartestModel } from "@/lib/models";
import { fetchLiveModels } from "@/lib/llm";
import { isLocalDesktopRuntime, prewarmLocalShellWorker } from "@/lib/local-fs";
import { warmActiveMcpServersInBackground } from "@/lib/mcp-client";

export async function GET() {
  if (isLocalDesktopRuntime()) {
    // Pre-warm configured MCP servers & persistent PowerShell worker on app boot
    warmActiveMcpServersInBackground();
    prewarmLocalShellWorker();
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
