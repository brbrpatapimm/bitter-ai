import { Logo } from "@/components/logo";
import { InboxSkeleton, SidebarSkeleton } from "@/components/app/workspace-skeleton";
import { Skeleton } from "@/components/ui/skeleton";

const EARLY_WORKSPACE_MAXIMIZE_SCRIPT = `
(function () {
  try {
    var inv =
      (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) ||
      (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke);
    if (typeof inv === "function") {
      inv("window_set_mode", { mode: "workspace" }).catch(function () {});
    }
  } catch (e) {}
})();
`;

export default function AppLoading() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading Bitter AI workspace"
      className="flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground select-none"
    >
      <script
        dangerouslySetInnerHTML={{ __html: EARLY_WORKSPACE_MAXIMIZE_SCRIPT }}
      />
      <span className="sr-only">Loading Bitter AI workspace</span>

      {/* Topbar skeleton matching WorkspaceShell header (h-10) */}
      <header
        data-tauri-drag-region="deep"
        className="flex h-10 shrink-0 items-center justify-between border-b border-border bg-sidebar px-3"
      >
        <div className="flex min-w-0 items-center gap-2">
          <Skeleton shape="rect" radius="sm" width={24} height={24} animation="shimmer" />
          <Logo variant="icon" size={18} />
          <span className="text-[13px] font-medium text-foreground">Bitter AI</span>
          <span className="text-muted-foreground">/</span>
          <Skeleton shape="line" width={72} className="h-3" animation="shimmer" />
        </div>

        <div className="flex items-center gap-1.5">
          <div className="hidden h-7 items-center gap-2 rounded-lg border border-border bg-card px-2.5 sm:inline-flex">
            <Skeleton shape="circle" width={13} animation="shimmer" />
            <Skeleton shape="line" width={42} className="h-2.5" animation="shimmer" />
            <Skeleton shape="rect" radius="sm" width={28} height={15} animation="shimmer" />
          </div>
          <Skeleton shape="rect" radius="sm" width={28} height={28} animation="shimmer" />
          <Skeleton
            shape="rect"
            radius="sm"
            width={92}
            height={28}
            className="hidden sm:block"
            animation="shimmer"
          />
          <Skeleton shape="rect" radius="sm" width={28} height={28} animation="shimmer" />
          <Skeleton shape="rect" radius="sm" width={28} height={28} animation="shimmer" />
        </div>
      </header>

      {/* Main 2-panel workspace skeleton matching Sidebar + Inbox/Main pane */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="hidden h-full w-[19%] min-w-[215px] max-w-[300px] shrink-0 border-r border-border md:block">
          <SidebarSkeleton />
        </div>
        <main className="min-w-0 flex-1 overflow-hidden">
          <InboxSkeleton />
        </main>
      </div>
    </div>
  );
}
