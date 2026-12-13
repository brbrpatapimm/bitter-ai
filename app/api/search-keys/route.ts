import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import {
  getMaskedSearchKeysStatus,
  saveSearchApiKey,
  type SearchApiProvider,
} from "@/lib/search-keys";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const updateSchema = z.object({
  provider: z.enum(["tavily", "brave", "serpapi", "tineye"]),
  apiKey: z.string().max(400),
});

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }
  return NextResponse.json({ keys: getMaskedSearchKeysStatus() });
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid provider or API key", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const keys = saveSearchApiKey(
    parsed.data.provider as SearchApiProvider,
    parsed.data.apiKey
  );
  return NextResponse.json({ ok: true, keys });
}
