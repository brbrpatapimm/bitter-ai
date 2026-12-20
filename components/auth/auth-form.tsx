"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import useMeasure from "react-use-measure";
import { Github, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { presets, press, springs } from "@/lib/motion";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { openExternalAuthUrl, useAuthFlow } from "@/components/auth/use-auth-flow";

export function AuthForm() {
  const {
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
  } = useAuthFlow();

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
                    active ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground"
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
                    <Button type="button" variant="outline" size="xs" disabled={resending} onClick={handleResendConfirmation}>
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
                            if (notice.oauthUrl) openExternalAuthUrl(notice.oauthUrl).catch(() => {});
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
                <Input id="email" type="email" autoComplete="email" placeholder="name@domain.com" {...form.register("email")} />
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
