import { NextResponse } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { completeDesktopHandoff, failDesktopHandoff } from "@/lib/desktop-auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { getTrustedOrigin } from "@/lib/request-security";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const origin = getTrustedOrigin(request);
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type") as EmailOtpType | null;
  const errorCode = searchParams.get("error_code");
  const desktopHandoff = isLocalDesktopRuntime() ? searchParams.get("desktop_handoff") : null;
  const next = searchParams.get("next") ?? "/app";
  const safeNext = next.startsWith("/") && !next.startsWith("//") ? next : "/app";

  if (errorCode) {
    if (desktopHandoff) {
      failDesktopHandoff(desktopHandoff, errorCode);
      return NextResponse.redirect(`${origin}/auth/desktop-done?status=error`);
    }
    return NextResponse.redirect(
      `${origin}/login?error_code=${encodeURIComponent(errorCode)}`
    );
  }

  const supabase = await createClient();

  if (tokenHash && type) {
    const { error } = await supabase.auth.verifyOtp({
      token_hash: tokenHash,
      type,
    });
    if (!error) {
      return NextResponse.redirect(`${origin}${safeNext}`);
    }
    return NextResponse.redirect(`${origin}/login?error_code=otp_expired`);
  }

  if (code) {
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      if (desktopHandoff && data.session) {
        completeDesktopHandoff(
          desktopHandoff,
          data.session.access_token,
          data.session.refresh_token
        );
        return NextResponse.redirect(`${origin}/auth/desktop-done?status=ok`);
      }
      return NextResponse.redirect(`${origin}${safeNext}`);
    }

    if (desktopHandoff) {
      failDesktopHandoff(desktopHandoff, error.message);
      return NextResponse.redirect(`${origin}/auth/desktop-done?status=error`);
    }

    const msg = error.message.toLowerCase();
    if (msg.includes("code verifier") || msg.includes("pkce")) {
      return NextResponse.redirect(`${origin}/login?verified=1`);
    }
    return NextResponse.redirect(`${origin}/login?error=auth`);
  }

  if (desktopHandoff) {
    failDesktopHandoff(desktopHandoff, "Missing code");
    return NextResponse.redirect(`${origin}/auth/desktop-done?status=error`);
  }
  return NextResponse.redirect(`${origin}/login?error=auth`);
}
