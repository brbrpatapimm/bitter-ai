"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { AnimatePresence, motion } from "motion/react";
import useMeasure from "react-use-measure";
import { Github, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { createClient } from "@/lib/supabase/client";
import { invokeTauri, isTauriDesktop, windowSetMode } from "@/lib/tauri";
import { presets, press, springs } from "@/lib/motion";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";

const authSchema = z.object({
  email: z.string().email("Please enter a valid email address"),
  password: z.string().min(6, "Password must be at least 6 characters"),
});

type AuthValues = z.infer<typeof authSchema>;

function extractErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === "string" && err.trim()) return err;
  if (err instanceof Error && err.message.trim()) return err.message;
  return fallback;
}

export function AuthForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextPath = searchParams.get("next") || "/app";
  const authError = searchParams.get("error");
  const queryErrorCode = searchParams.get("error_code");
  const isVerified = searchParams.get("verified") === "1";

  const [mode, setMode] = React.useState<"login" | "signup">("login");
  const [oauthLoading, setOauthLoading] = React.useState<"google" | "github" | null>(null);
  const [notice, setNotice] = React.useState<{
    tone: "info" | "error";
    text: string;
    canResend?: boolean;
    canCancelOAuth?: boolean;
    oauthUrl?: string;
  } | null>(null);
  const [resending, setResending] = React.useState(false);
  const pollTimerRef = React.useRef<ReturnType<typeof setInterval> | null>(null);

  React.useEffect(() => {
    windowSetMode("auth");
    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    };
  }, []);

  function stopDesktopPoll() {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    setOauthLoading(null);
  }

  const form = useForm<AuthValues>({
    resolver: zodResolver(authSchema),
    defaultValues: { email: "", password: "" },
  });

  React.useEffect(() => {
    const hashParams = new URLSearchParams(
      typeof window !== "undefined" ? window.location.hash.replace(/^#/, "") : ""
    );
    const hashErrorCode = hashParams.get("error_code");
    const effectiveCode = queryErrorCode || hashErrorCode;

    if (isVerified) {
      setMode("login");
      setNotice({
        tone: "info",
        text: "Your email is verified. Sign in with your email and password.",
      });
    } else if (effectiveCode === "otp_expired" || effectiveCode === "access_denied") {
      setMode("login");
      setNotice({
        tone: "info",
        text: "The verification link has expired. If your account is already active, sign in with your email and password.",
        canResend: true,
      });
    } else if (authError) {
      setNotice({
        tone: "error",
        text: "Authentication failed. Please try signing in again.",
      });
    }

    if (
      typeof window !== "undefined" &&
      (window.location.hash.includes("error") || authError || queryErrorCode || isVerified)
    ) {
      const cleanUrl =
        nextPath && nextPath !== "/app"
          ? `/login?next=${encodeURIComponent(nextPath)}`
          : "/login";
      window.history.replaceState(null, "", cleanUrl);
    }
  }, [authError, queryErrorCode, isVerified, nextPath]);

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
      const json = (await res.json()) as {
        external?: Record<string, boolean>;
      };
      if (json.external && typeof json.external[provider] === "boolean") {
        return json.external[provider];
      }
      return true;
    } catch {
      return true;
    }
  }

  async function handleResendConfirmation() {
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
      if (error) {
        toast.error(error.message);
      } else {
        toast.success("Verification email sent");
      }
    } finally {
      setResending(false);
    }
  }

  async function openExternalAuthUrl(url: string): Promise<boolean> {
    // 1. Primary: Tauri native command
    try {
      await invokeTauri("open_desktop_auth", { url });
      return true;
    } catch {
      // Fall through to embedded local server launcher
    }

    // 2. Secondary: Local embedded Next.js server launcher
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

    // 3. Final fallback
    const popup = window.open(url, "_blank", "noopener,noreferrer");
    return Boolean(popup);
  }

  async function onSubmit(values: AuthValues) {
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
          setNotice({
            tone: "error",
            text: "Invalid email or password",
          });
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
      setNotice({
        tone: "info",
        text: "This email is already registered. Please sign in.",
      });
    } else {
      setMode("login");
      setNotice({
        tone: "info",
        text: "Check your inbox to verify your email, then sign in with your email and password.",
        canResend: true,
      });
    }
  }

  async function handleOAuth(provider: "google" | "github") {
    setOauthLoading(provider);
    setNotice(null);

    const enabled = await isProviderEnabled(provider);
    if (!enabled) {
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
      try {
        const res = await fetch("/api/auth/desktop", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider }),
        });
        if (!res.ok) throw new Error("Failed to start browser sign-in");
        const { id, startUrl } = (await res.json()) as {
          id: string;
          startUrl: string;
        };

        const opened = await openExternalAuthUrl(startUrl);
        if (!opened) {
          throw new Error("Could not open your system browser");
        }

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
            setNotice({
              tone: "error",
              text: "Sign-in timed out. Please try again.",
            });
            return;
          }
          try {
            const pollRes = await fetch(
              `/api/auth/desktop?id=${encodeURIComponent(id)}`,
              { cache: "no-store" }
            );
            if (!pollRes.ok) return;
            const data = (await pollRes.json()) as {
              status: "pending" | "ready" | "error" | "expired";
              access_token?: string;
              refresh_token?: string;
              error?: string;
            };

            if (data.status === "ready" && data.access_token && data.refresh_token) {
              stopDesktopPoll();
              const supabase = createClient();
              const { error } = await supabase.auth.setSession({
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
              setNotice({
                tone: "error",
                text: data.error || "Sign-in was canceled or failed",
              });
            }
          } catch {
            // Keep polling on transient error
          }
        }, 1000);
        return;
      } catch (err) {
        stopDesktopPoll();
        toast.error(extractErrorMessage(err, "Failed to open browser"));
        return;
      }
    }

    const supabase = createClient();
    const { error } = await supabase.auth.signInWithOAuth({
      provider,
      options: {
        redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(nextPath)}`,
        queryParams:
          provider === "google" ? { prompt: "select_account" } : undefined,
      },
    });

    if (error) {
      toast.error(error.message);
      setOauthLoading(null);
    }
  }

  const isSubmitting = form.formState.isSubmitting;
  const [cardMeasureRef, cardBounds] = useMeasure({ offsetSize: true });

  return (
    <motion.div
      initial={{ opacity: 0, y: 10, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={springs.smooth}
      className="w-full max-w-[384px] overflow-hidden rounded-xl border border-border bg-card shadow-[var(--surface-highlight)]"
    >
      <motion.div
        animate={{ height: cardBounds.height > 0 ? cardBounds.height : "auto" }}
        transition={springs.smooth}
        className="overflow-hidden"
      >
        <div ref={cardMeasureRef} className="p-6">
          {/* Sliding Auth Mode Switch with Wingo springs.snappy */}
          <div className="grid h-9 w-full grid-cols-2 rounded-lg border border-border bg-muted/70 p-0.5 dark:bg-background">
            {(
              [
                { id: "login", label: "Sign in" },
                { id: "signup", label: "Sign up" },
              ] as const
            ).map((tab) => {
              const active = mode === tab.id;
              return (
                <motion.button
                  key={tab.id}
                  type="button"
                  {...press}
                  onClick={() => {
                    setMode(tab.id);
                    setNotice(null);
                  }}
                  className={cn(
                    "relative flex items-center justify-center rounded-md text-[13px] transition-colors duration-150 select-none",
                    active
                      ? "font-medium text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {active && (
                    <motion.span
                      layoutId="auth-mode-pill"
                      transition={springs.snappy}
                      className="surface-active absolute inset-0 rounded-md"
                    />
                  )}
                  <span className="relative z-10">{tab.label}</span>
                </motion.button>
              );
            })}
          </div>

          <div className="mt-5 space-y-4">
            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={oauthLoading !== null || isSubmitting}
                onClick={() => handleOAuth("google")}
                className="h-9"
              >
                {oauthLoading === "google" ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <svg className="size-4" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="currentColor"
                      d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27c3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10c5.35 0 9.25-3.67 9.25-9.09c0-1.15-.15-1.81-.15-1.81Z"
                    />
                  </svg>
                )}
                <span>Google</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={oauthLoading !== null || isSubmitting}
                onClick={() => handleOAuth("github")}
                className="h-9"
              >
                {oauthLoading === "github" ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Github className="size-4" />
                )}
                <span>GitHub</span>
              </Button>
            </div>

            <AnimatePresence initial={false}>
              {notice && (
                <motion.div
                  key={notice.text}
                  {...presets.fade}
                  className={
                    notice.tone === "error"
                      ? "space-y-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-xs text-foreground"
                      : "space-y-2 rounded-lg border border-border bg-background/70 px-3 py-2.5 text-xs text-text-secondary"
                  }
                >
                  <p>{notice.text}</p>
                  {notice.canResend && (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={resending}
                      onClick={handleResendConfirmation}
                    >
                      {resending ? "Sending..." : "Resend verification email"}
                    </Button>
                  )}
                  {notice.canCancelOAuth && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {notice.oauthUrl && (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => {
                            if (notice.oauthUrl) {
                              openExternalAuthUrl(notice.oauthUrl).catch(() => {});
                            }
                          }}
                        >
                          Reopen browser
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => {
                          stopDesktopPoll();
                          setNotice(null);
                        }}
                      >
                        Cancel
                      </Button>
                    </div>
                  )}
                </motion.div>
              )}
            </AnimatePresence>

            <div className="flex items-center gap-3">
              <Separator className="flex-1" />
              <span className="text-xs text-muted-foreground">or</span>
              <Separator className="flex-1" />
            </div>

            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4" noValidate>
              <div className="space-y-1.5">
                <Label htmlFor="email" className="text-xs font-normal text-text-secondary">
                  Email
                </Label>
                <Input
                  id="email"
                  type="email"
                  autoComplete="email"
                  placeholder="name@domain.com"
                  {...form.register("email")}
                />
                <AnimatePresence initial={false}>
                  {form.formState.errors.email && (
                    <motion.p {...presets.fade} className="text-xs text-destructive">
                      {form.formState.errors.email.message}
                    </motion.p>
                  )}
                </AnimatePresence>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="password" className="text-xs font-normal text-text-secondary">
                  Password
                </Label>
                <Input
                  id="password"
                  type="password"
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  placeholder="••••••••"
                  {...form.register("password")}
                />
                <AnimatePresence initial={false}>
                  {form.formState.errors.password && (
                    <motion.p {...presets.fade} className="text-xs text-destructive">
                      {form.formState.errors.password.message}
                    </motion.p>
                  )}
                </AnimatePresence>
              </div>

              <Button type="submit" className="h-9 w-full" disabled={isSubmitting}>
                {isSubmitting && <Loader2 className="size-4 animate-spin" />}
                <AnimatePresence mode="wait" initial={false}>
                  <motion.span
                    key={mode}
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={springs.snappy}
                  >
                    {mode === "login" ? "Sign in" : "Create account"}
                  </motion.span>
                </AnimatePresence>
              </Button>
            </form>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}
