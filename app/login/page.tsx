import * as React from "react";
import { PublicHeader } from "@/components/public-header";
import { AuthForm } from "@/components/auth/auth-form";

const EARLY_AUTH_WINDOW_SCRIPT = `
(function () {
  try {
    var inv =
      (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) ||
      (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke);
    if (typeof inv === "function") {
      inv("window_set_mode", { mode: "auth" }).catch(function () {});
    }
  } catch {
    // Ignore early inline auth window script failures before React mounts
  }
})();
`;

export default function LoginPage() {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <script
        dangerouslySetInnerHTML={{ __html: EARLY_AUTH_WINDOW_SCRIPT }}
      />
      <PublicHeader maxWidthClass="max-w-6xl" />

      <main className="flex flex-1 flex-col items-center justify-center px-5 py-6">
        <div className="mb-5 text-center">
          <h1 className="text-xl font-medium tracking-[-0.015em] text-foreground">
            Sign in to Bitter AI
          </h1>
          <p className="mt-1 text-sm text-text-secondary">
            Continue your workspace and conversation history
          </p>
        </div>

        <React.Suspense
          fallback={
            <div className="h-[348px] w-full max-w-[384px] rounded-xl border border-border bg-card" />
          }
        >
          <AuthForm />
        </React.Suspense>
      </main>
    </div>
  );
}
