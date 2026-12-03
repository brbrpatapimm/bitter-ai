import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { Logo } from "@/components/logo";
import { PublicHeader } from "@/components/public-header";
import { Button } from "@/components/ui/button";
import { HeroMockup } from "@/components/landing/hero-mockup";
import { InteractiveCapabilities } from "@/components/landing/interactive-capabilities";

export default async function LandingPage() {
  let isLoggedIn = false;
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    isLoggedIn = Boolean(user);
  } catch {
    isLoggedIn = false;
  }

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <PublicHeader
        rightSlot={
          isLoggedIn ? (
            <Button asChild size="sm">
              <Link href="/app">Open Workspace</Link>
            </Button>
          ) : (
            <div className="flex items-center gap-3">
              <Link
                href="/login"
                className="px-2 py-1 text-[13px] text-text-secondary transition-colors duration-150 hover:text-foreground"
              >
                Sign in
              </Link>
              <Button asChild size="sm">
                <Link href="/login">Get started</Link>
              </Button>
            </div>
          )
        }
      />

      <main className="flex-1">
        {/* Hero Section: Composed Asymmetric Header + Interactive Product Moment */}
        <section className="mx-auto max-w-6xl px-6 pt-16 pb-16 md:pt-24 md:pb-20">
          <div className="grid grid-cols-1 items-end gap-8 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <h1 className="text-[38px] leading-[1.06] font-medium tracking-[-0.025em] text-foreground sm:text-[52px] lg:text-[58px]">
                Review diffs and run local CLI from one window
              </h1>
            </div>

            <div className="lg:col-span-5 lg:pb-1">
              <p className="max-w-[34rem] text-[16px] leading-[26px] text-text-secondary sm:text-[17px]">
                Bitter AI reads project folders on your computer, drafts line-by-line edits, and executes PowerShell and terminal commands directly.
              </p>
              <div className="mt-6 flex flex-wrap items-center gap-3">
                <Button asChild size="lg">
                  <Link href={isLoggedIn ? "/app" : "/login"}>
                    <span>{isLoggedIn ? "Open Workspace" : "Get started"}</span>
                    <ArrowRight className="size-4" />
                  </Link>
                </Button>
                <Button asChild variant="secondary" size="lg">
                  <a href="#workflow">See how it works</a>
                </Button>
              </div>
            </div>
          </div>

          <div className="mt-12 md:mt-14">
            <HeroMockup />
          </div>
        </section>

        {/* Capabilities Section: Interactive Asymmetric 7 / 5 Grid */}
        <section id="workflow" className="border-t border-border">
          <div className="mx-auto max-w-6xl px-6 py-16 md:py-24">
            <div className="max-w-xl">
              <h2 className="text-2xl font-medium tracking-[-0.015em] text-foreground sm:text-[30px]">
                Built for daily workflows in your editor and terminal
              </h2>
            </div>

            <InteractiveCapabilities />
          </div>
        </section>
      </main>

      <footer className="border-t border-border">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-6 text-xs text-muted-foreground">
          <Logo variant="wordmark" size={16} />
          <div className="flex items-center gap-5">
            <Link
              href="/login"
              className="transition-colors duration-150 hover:text-foreground"
            >
              Sign in
            </Link>
            <Link
              href="/app"
              className="transition-colors duration-150 hover:text-foreground"
            >
              Workspace
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
