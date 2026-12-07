import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { readAgentPreferences, writeAgentPreferences } from "@/lib/agent-context";
import { resetModelsCache } from "@/lib/llm";
import {
  clearLocalLlmDiscoveryCache,
  discoverLocalOfflineLlms,
  pullOllamaModelSafe,
} from "@/lib/local-llm-hub";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { searchParams } = new URL(request.url);
  const force = searchParams.get("refresh") === "1";
  const prefs = readAgentPreferences();
  const snapshot = await discoverLocalOfflineLlms({
    forceRefresh: force,
    customBaseUrl: prefs.customLocalLlmUrl,
  });

  return NextResponse.json({
    ok: true,
    localOnlyPrivacyMode: prefs.localOnlyPrivacyMode,
    customLocalLlmUrl: prefs.customLocalLlmUrl,
    ...snapshot,
  });
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }

  if (body.action === "pull" && typeof body.modelTag === "string") {
    const pullRes = await pullOllamaModelSafe(body.modelTag);
    resetModelsCache();
    return NextResponse.json({ ok: pullRes.ok, output: pullRes.output });
  }

  const patch: Partial<{ localOnlyPrivacyMode: boolean; customLocalLlmUrl: string }> = {};
  if (typeof body.localOnlyPrivacyMode === "boolean") {
    patch.localOnlyPrivacyMode = body.localOnlyPrivacyMode;
  }
  if (typeof body.customLocalLlmUrl === "string") {
    const cleaned = body.customLocalLlmUrl.trim();
    if (!cleaned || /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(cleaned)) {
      patch.customLocalLlmUrl = cleaned;
    } else {
      return NextResponse.json(
        { error: "Custom local LLM URL must be a loopback address (http://127.0.0.1:... or http://localhost:...)." },
        { status: 400 }
      );
    }
  }

  const nextPrefs = Object.keys(patch).length > 0 ? writeAgentPreferences(patch) : readAgentPreferences();
  clearLocalLlmDiscoveryCache();
  resetModelsCache();
  const snapshot = await discoverLocalOfflineLlms({
    forceRefresh: true,
    customBaseUrl: nextPrefs.customLocalLlmUrl,
  });

  return NextResponse.json({
    ok: true,
    localOnlyPrivacyMode: nextPrefs.localOnlyPrivacyMode,
    customLocalLlmUrl: nextPrefs.customLocalLlmUrl,
    ...snapshot,
  });
}
