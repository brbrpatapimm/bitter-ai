"use client";

import { Loader2, PanelLeft, PanelRight, RotateCcw, Search, Settings } from "lucide-react";
import { motion } from "motion/react";
import { DesktopWindowControls } from "@/components/desktop-window-controls";
import { Logo } from "@/components/logo";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { press } from "@/lib/motion";

interface WorkspaceTitlebarProps {
  workspaceName?: string;
  updateVersion?: string | null;
  applyingUpdate: boolean;
  settingsOpen: boolean;
  editorOpen: boolean;
  hasPendingProposals: boolean;
  onToggleSidebar: () => void;
  onOpenSearch: () => void;
  onToggleEditor: () => void;
  onToggleSettings: () => void;
  onRestartToUpdate: () => void;
}

export function WorkspaceTitlebar({
  workspaceName,
  updateVersion,
  applyingUpdate,
  settingsOpen,
  editorOpen,
  hasPendingProposals,
  onToggleSidebar,
  onOpenSearch,
  onToggleEditor,
  onToggleSettings,
  onRestartToUpdate,
}: WorkspaceTitlebarProps) {
  return (
    <header
      data-tauri-drag-region="deep"
      className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border bg-sidebar px-3 select-none"
    >
      <div className="flex min-w-0 items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          data-tauri-drag-region="false"
          aria-label="Toggle sidebar (Ctrl+B)"
          title="Toggle sidebar (Ctrl+B)"
          onClick={onToggleSidebar}
        >
          <PanelLeft className="size-4" />
        </Button>
        <Logo variant="icon" size={18} />
        <span className="shrink-0 text-[13px] font-medium text-foreground">Bitter AI</span>
        {workspaceName !== undefined && (
          <>
            <span className="text-muted-foreground">/</span>
            <span className="truncate text-xs text-muted-foreground">
              {workspaceName}
            </span>
          </>
        )}
      </div>

      <div data-tauri-drag-region="false" className="flex shrink-0 items-center gap-1">
        {updateVersion !== undefined && (
          <button
            type="button"
            disabled={applyingUpdate}
            onClick={() => void onRestartToUpdate()}
            title={`Update to Bitter AI v${updateVersion} and restart`}
            className="bitter-update-filament inline-flex h-7 items-center gap-1.5 rounded-[7px] border border-foreground/[0.08] bg-foreground/[0.03] px-2.5 text-xs font-medium text-foreground/90 transition-colors duration-150 hover:border-foreground/[0.16] hover:bg-foreground/[0.06] hover:text-foreground disabled:cursor-wait disabled:opacity-70 dark:border-white/[0.055] dark:bg-white/[0.025] dark:hover:border-white/[0.12] dark:hover:bg-white/[0.05]"
          >
            {applyingUpdate ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <RotateCcw className="size-3 stroke-[1.8]" />
            )}
            <span>
              {applyingUpdate ? "Updating..." : "Restart to Update"}
            </span>
          </button>
        )}

        <motion.button
          type="button"
          {...press}
          title="Command Palette (Ctrl+K)"
          onClick={onOpenSearch}
          className="hidden h-7 items-center gap-2 rounded-lg border border-border bg-card px-2.5 text-xs text-muted-foreground transition-colors duration-150 ease-[var(--motion-ease-out)] hover:bg-secondary hover:text-foreground sm:inline-flex"
        >
          <Search className="size-3.5 stroke-[1.5]" />
          <span>Search</span>
          <span className="inline-flex items-center gap-0.5">
            <Kbd className="h-4 min-w-4 px-1 text-[10px]">Ctrl</Kbd>
            <Kbd className="h-4 min-w-4 px-1 text-[10px]">K</Kbd>
          </span>
        </motion.button>

        <Button
          type="button"
          variant={editorOpen ? "secondary" : "ghost"}
          size="sm"
          onClick={onToggleEditor}
          className="h-7 gap-1.5 px-2.5 text-xs"
        >
          <PanelRight className="size-3.5" />
          <span>
            {editorOpen ? "Hide Editor" : "Open Editor"}
          </span>
          {hasPendingProposals && (
            <span className="size-1.5 rounded-full bg-espresso" />
          )}
        </Button>

        <ThemeToggle />

        <Button
          type="button"
          variant={settingsOpen ? "secondary" : "ghost"}
          size="icon-sm"
          aria-label="Settings"
          title="Settings (Ctrl+,)"
          onClick={onToggleSettings}
        >
          <Settings className="size-4" />
        </Button>

        <DesktopWindowControls />
      </div>
    </header>
  );
}
