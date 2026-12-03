import { NextResponse } from "next/server";
import { MODEL_PRESETS, pickSmartestModel } from "@/lib/models";
import { fetchLiveModels } from "@/lib/llm";

export async function GET() {
  const { models, live } = await fetchLiveModels();
  const smartestModel = pickSmartestModel(models);
  return NextResponse.json({
    presets: Object.values(MODEL_PRESETS),
    models,
    live,
    smartestModel,
  });
}
