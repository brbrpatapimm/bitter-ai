import { NextResponse, type NextRequest } from "next/server";
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { hasPendingDesktopHandoff } from "@/lib/desktop-auth";

function getLocalOrigin(request: NextRequest): string {
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host");
  const proto =
    request.headers.get("x-forwarded-proto") ||
    request.nextUrl.protocol.replace(":", "") ||
    "http";
  if (host && !host.startsWith("0.0.0.0")) {
    return `${proto}://${host}`;
  }
  return request.nextUrl.origin.replace("0.0.0.0", "localhost");
}

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const id = searchParams.get("id");
  const provider = searchParams.get("provider");
  const origin = getLocalOrigin(request);

  if (!id || (provider !== "google" && provider !== "github") || !hasPendingDesktopHandoff(id)) {
    return NextResponse.redirect(`${origin}/login?error=auth`);
  }

  const pendingCookies: Array<{
    name: string;
    value: string;
    options: CookieOptions;
  }> = [];

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: Array<{ name: string; value: string; options: CookieOptions }>) {
          pendingCookies.push(...cookiesToSet);
        },
      },
    }
  );

  const { data, error } = await supabase.auth.signInWithOAuth({
    provider,
    options: {
      redirectTo: `${origin}/auth/callback?desktop_handoff=${encodeURIComponent(id)}`,
      skipBrowserRedirect: true,
      queryParams:
        provider === "google"
          ? { prompt: "select_account" }
          : undefined,
    },
  });

  if (error || !data.url) {
    return NextResponse.redirect(`${origin}/login?error=auth`);
  }

  const response = NextResponse.redirect(data.url);
  for (const { name, value, options } of pendingCookies) {
    response.cookies.set(name, value, options);
  }
  return response;
}
