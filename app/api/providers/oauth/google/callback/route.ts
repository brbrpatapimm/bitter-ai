import { NextResponse } from "next/server";
import { resetModelsCache } from "@/lib/llm";
import {
  completeGoogleOAuthCallback,
  renderOAuthCallbackHtml,
} from "@/lib/providers-hub";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = (url.searchParams.get("code") || "").trim();
  const state = (url.searchParams.get("state") || "").trim();
  const oauthError = (url.searchParams.get("error") || "").trim();

  if (oauthError) {
    return new NextResponse(
      renderOAuthCallbackHtml({
        ok: false,
        title: "Google sign-in canceled",
        detail: oauthError,
      }),
      { status: 400, headers: { "Content-Type": "text/html; charset=utf-8" } }
    );
  }

  if (!code || !state) {
    return new NextResponse(
      renderOAuthCallbackHtml({
        ok: false,
        title: "Invalid callback",
        detail: "Missing authorization code or state parameter.",
      }),
      { status: 400, headers: { "Content-Type": "text/html; charset=utf-8" } }
    );
  }

  const res = await completeGoogleOAuthCallback({ code, state });
  if (res.ok) {
    resetModelsCache();
    return new NextResponse(
      renderOAuthCallbackHtml({
        ok: true,
        title: "Gemini connected",
        detail: `Signed in as ${res.accountLabel || "Google account"} (${res.modelsCount ?? 0} models ready). You can return to Bitter AI.`,
      }),
      { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } }
    );
  }

  return new NextResponse(
    renderOAuthCallbackHtml({
      ok: false,
      title: "Google sign-in failed",
      detail: res.error || "Could not complete Google OAuth.",
    }),
    { status: 400, headers: { "Content-Type": "text/html; charset=utf-8" } }
  );
}
