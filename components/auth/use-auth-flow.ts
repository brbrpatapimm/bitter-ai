"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { invokeTauri, isTauriDesktop, windowSetMode } from "@/lib/tauri";

export const authSchema = z.object({
  email: z.string().email("Please enter a valid email address"),
  password: z.string().min(6, "Password must be at least 6 characters"),
});

export type AuthValues = z.infer<typeof authSchema>;

export interface AuthNotice {
  tone: "info" | "error";
  text: string;
  canResend?: boolean;
  canCancelOAuth?: boolean;
  oauthUrl?: string;
}

function extractErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === "string" && err.trim()) return err;
  if (err instanceof Error && err.message.trim()) return err.message;
  return fallback;
}

async function isProviderEnabled(provider: "google" | "github"): Promise<boolean> {
  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !anonKey) return true;
    const res = await fetch(`${url}/auth/v1/settings`, {
      headers: { apikey: anonKey },
      cache: "no-store",
    });
    if (!res.ok) return true;
    const json = (await res.json()) as { external?: Record<string, boolean> };
    if (json.external && typeof json.external[provider] === "boolean") {
      return json.external[provider];
    }
    return true;
  } catch {
    return true;
  }
}

export async function openExternalAuthUrl(url: string): Promise<boolean> {
  try {
    await invokeTauri("open_desktop_auth", { url });
    return true;
  } catch {
    // Fall through to embedded local server launcher
  }
  try {
    const res = await fetch("/api/auth/desktop", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "open", url }),
    });
    if (res.ok) {
      const data = (await res.json()) as { opened?: boolean };
      if (data.opened) return true;
    }
  } catch {
    // Fall through to window.open
  }
  return Boolean(window.open(url, "_blank", "noopener,noreferrer"));
}

export function useAuthFlow() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextPath = searchParams.get("next") || "/app";
  const authError = searchParams.get("error");
  const queryErrorCode = searchParams.get("error_code");
  const isVerified = searchParams.get("verified") === "1";

  const [mode, setMode] = React.useState<"login" | "signup">("login");
  const [oauthLoading, setOauthLoading] = React.useState<"google" | "github" | null>(null);
  const [notice, setNotice] = React.useState<AuthNotice | null>(null);
  const [resending, setResending] = React.useState(false);
  const pollTimerRef = React.useRef<ReturnType<typeof setInterval> | null>(null);

  const form = useForm<AuthValues>({
    resolver: zodResolver(authSchema),
    defaultValues: { email: "", password: "" },
  });

  const stopDesktopPoll = React.useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    setOauthLoading(null);
  }, []);

  React.useEffect(() => {
    windowSetMode("auth");
    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    };
  }, []);

  React.useEffect(() => {
    const hashParams = new URLSearchParams(
      typeof window !== "undefined" ? window.location.hash.replace(/^#/, "") : ""
    );
    const effectiveCode = queryErrorCode || hashParams.get("error_code");

    if (isVerified) {
      setMode("login");
      setNotice({ tone: "info", text: "Your email is verified. Sign in with your email and password." });
    } else if (effectiveCode === "otp_expired" || effectiveCode === "access_denied") {
      setMode("login");
      setNotice({
        tone: "info",
        text: "The verification link has expired. If your account is already active, sign in with your email and password.",
        canResend: true,
      });
    } else if (authError) {
      setNotice({ tone: "error", text: "Authentication failed. Please try signing in again." });
    }

    if (
      typeof window !== "undefined" &&
      (window.location.hash.includes("error") || authError || queryErrorCode || isVerified)
    ) {
      const cleanUrl =
        nextPath && nextPath !== "/app" ? `/login?next=${encodeURIComponent(nextPath)}` : "/login";
      window.history.replaceState(null, "", cleanUrl);
    }
  }, [authError, queryErrorCode, isVerified, nextPath]);

  const handleResendConfirmation = async () => {
    const email = form.getValues("email").trim();
    if (!email) {
      toast.error("Please enter your email address first");
      return;
    }
    setResending(true);
    try {
      const supabase = createClient();
      const { error } = await supabase.auth.resend({
        type: "signup",
        email,
        options: {
          emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(nextPath)}`,
        },
      });
      if (error) toast.error(error.message);
      else toast.success("Verification email sent");
    } finally {
      setResending(false);
    }
  };

  const onSubmit = async (values: AuthValues) => {
    setNotice(null);
    const supabase = createClient();

    if (mode === "login") {
      const { error } = await supabase.auth.signInWithPassword(values);
      if (error) {
        const lower = error.message.toLowerCase();
        if (lower.includes("email not confirmed")) {
          setNotice({
            tone: "error",
            text: "Your email is not verified yet. Check your inbox or resend the verification link.",
            canResend: true,
          });
        } else if (lower.includes("invalid login credentials")) {
          setNotice({ tone: "error", text: "Invalid email or password" });
        } else {
          toast.error(error.message);
        }
        return;
      }
      void windowSetMode("workspace");
      router.push(nextPath.startsWith("/") ? nextPath : "/app");
      router.refresh();
      return;
    }

    const { data, error } = await supabase.auth.signUp({
      email: values.email,
      password: values.password,
      options: {
        emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(nextPath)}`,
      },
    });
    if (error) {
      toast.error(error.message);
      return;
    }
    if (data.session) {
      void windowSetMode("workspace");
      router.push("/app");
      router.refresh();
    } else if (data.user && data.user.identities && data.user.identities.length === 0) {
      setMode("login");
      setNotice({ tone: "info", text: "This email is already registered. Please sign in." });
    } else {
      setMode("login");
      setNotice({
        tone: "info",
        text: "Check your inbox to verify your email, then sign in with your email and password.",
        canResend: true,
      });
    }
  };

  const startDesktopOAuth = async (provider: "google" | "github") => {
    try {
      const res = await fetch("/api/auth/desktop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider }),
      });
      if (!res.ok) throw new Error("Failed to start browser sign-in");
      const { id, startUrl } = (await res.json()) as { id: string; startUrl: string };
      if (!(await openExternalAuthUrl(startUrl))) throw new Error("Could not open your system browser");

      const label = provider === "google" ? "Google" : "GitHub";
      setNotice({
        tone: "info",
        text: `Browser opened. Choose your ${label} account to sign in to Bitter AI automatically.`,
        canCancelOAuth: true,
        oauthUrl: startUrl,
      });

      const startedAt = Date.now();
      pollTimerRef.current = setInterval(async () => {
        if (Date.now() - startedAt > 5 * 60 * 1000) {
          stopDesktopPoll();
          setNotice({ tone: "error", text: "Sign-in timed out. Please try again." });
          return;
        }
        try {
          const pollRes = await fetch(`/api/auth/desktop?id=${encodeURIComponent(id)}`, { cache: "no-store" });
          if (!pollRes.ok) return;
          const data = (await pollRes.json()) as {
            status: "pending" | "ready" | "error" | "expired";
            access_token?: string;
            refresh_token?: string;
            error?: string;
          };
          if (data.status === "ready" && data.access_token && data.refresh_token) {
            stopDesktopPoll();
            const { error } = await createClient().auth.setSession({
              access_token: data.access_token,
              refresh_token: data.refresh_token,
            });
            if (error) {
              toast.error(error.message);
              return;
            }
            await invokeTauri("focus_main_window").catch(() => {});
            void windowSetMode("workspace");
            router.push(nextPath.startsWith("/") ? nextPath : "/app");
            router.refresh();
          } else if (data.status === "error" || data.status === "expired") {
            stopDesktopPoll();
            setNotice({ tone: "error", text: data.error || "Sign-in was canceled or failed" });
          }
        } catch {
          // Keep polling on transient error
        }
      }, 1000);
    } catch (err) {
      stopDesktopPoll();
      toast.error(extractErrorMessage(err, "Failed to open browser"));
    }
  };

  const handleOAuth = async (provider: "google" | "github") => {
    setOauthLoading(provider);
    setNotice(null);
    if (!(await isProviderEnabled(provider))) {
      const label = provider === "google" ? "Google" : "GitHub";
      setNotice({
        tone: "info",
        text: `${label} sign-in is not enabled in Supabase Dashboard. Use email and password or enable the ${label} provider.`,
      });
      toast.error(`${label} provider is not enabled`);
      setOauthLoading(null);
      return;
    }

    if (isTauriDesktop()) {
      await startDesktopOAuth(provider);
      return;
    }

    const { error } = await createClient().auth.signInWithOAuth({
      provider,
      options: {
        redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(nextPath)}`,
        queryParams: provider === "google" ? { prompt: "select_account" } : undefined,
      },
    });
    if (error) {
      toast.error(error.message);
      setOauthLoading(null);
    }
  };

  return {
    form,
    mode,
    setMode,
    oauthLoading,
    notice,
    setNotice,
    resending,
    stopDesktopPoll,
    handleResendConfirmation,
    onSubmit,
    handleOAuth,
  };
}
