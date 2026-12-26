"use client";

import * as React from "react";
import { motion } from "motion/react";
import type { ImperativePanelHandle } from "react-resizable-panels";
import { cn } from "@/lib/utils";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";

import type { ReactNode } from "react";

const EDITOR_SPRING_SNAP = {
  type: "spring" as const,
  stiffness: 380,
  damping: 32,
  mass: 0.9,
};

const EDITOR_CLOSE_DURATION_MS = 165;

interface WorkspacePanelsProps {
  settingsOpen: boolean;
  showSidebar: boolean;
  showEditor: boolean;
  wideEditor?: boolean;
  sidebar: ReactNode;
  main: ReactNode;
  editor: ReactNode;
}

export function WorkspacePanels({
  settingsOpen,
  showSidebar,
  showEditor,
  wideEditor = false,
  sidebar,
  main,
  editor,
}: WorkspacePanelsProps) {
  const [mountEditor, setMountEditor] = React.useState(showEditor);
  const [closingEditor, setClosingEditor] = React.useState(false);
  const editorPanelRef = React.useRef<ImperativePanelHandle | null>(null);

  React.useEffect(() => {
    if (showEditor) {
      setClosingEditor(false);
      setMountEditor(true);
      return;
    }
    if (!mountEditor) return;
    setClosingEditor(true);
    const timer = window.setTimeout(() => {
      setMountEditor(false);
      setClosingEditor(false);
    }, EDITOR_CLOSE_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [showEditor, mountEditor]);

  // Give Files / Diff / Terminal / Preview comfortable room, while keeping Overview sleek
  React.useEffect(() => {
    if (!mountEditor || closingEditor) return;
    const panel = editorPanelRef.current;
    if (!panel) return;
    try {
      const current = panel.getSize();
      if (wideEditor && current < 42) {
        panel.resize(46);
      } else if (!wideEditor && current > 24) {
        panel.resize(21);
      }
    } catch {
      // Panel layout may not be registered yet on initial mount
    }
  }, [wideEditor, mountEditor, closingEditor]);

  return (
    <div
      className={cn(
        "min-h-0 flex-1 overflow-hidden bg-[var(--shell)] pb-2 pr-2",
        !showSidebar && "pl-2",
        settingsOpen && "hidden"
      )}
    >
      <ResizablePanelGroup
        id="bitter-workspace-panels"
        direction="horizontal"
        className="h-full"
      >
        {showSidebar && (
          <>
            <ResizablePanel
              id="bitter-panel-sidebar"
              order={1}
              defaultSize={19}
              minSize={15}
              maxSize={28}
              className="h-full min-h-0 overflow-hidden"
            >
              {sidebar}
            </ResizablePanel>
            <ResizableHandle
              id="bitter-handle-sidebar"
              className="w-px bg-transparent after:w-2.5 hover:bg-foreground/15"
            />
          </>
        )}

        <ResizablePanel
          id="bitter-panel-main"
          order={2}
          defaultSize={mountEditor ? (wideEditor ? 45 : 58) : 81}
          minSize={28}
          data-joined-right={mountEditor ? "true" : undefined}
          className="h-full min-h-0 overflow-hidden"
        >
          {main}
        </ResizablePanel>

        {mountEditor && (
          <>
            <ResizableHandle
              id="bitter-handle-editor"
              className="w-px bg-border after:w-2.5 hover:bg-foreground/25"
            />
            <ResizablePanel
              ref={editorPanelRef}
              id="bitter-panel-editor"
              order={3}
              defaultSize={wideEditor ? 46 : 21}
              minSize={18}
              maxSize={62}
              data-joined-left="true"
              className="h-full min-h-0 overflow-hidden"
            >
              <motion.div
                initial={{ opacity: 0, x: 24 }}
                animate={
                  closingEditor
                    ? {
                        opacity: 0,
                        x: 16,
                        transition: { duration: 0.16, ease: [0.4, 0, 1, 1] },
                      }
                    : {
                        opacity: 1,
                        x: 0,
                        transition: EDITOR_SPRING_SNAP,
                      }
                }
                style={{ willChange: "transform, opacity" }}
                className="h-full min-h-0"
              >
                {editor}
              </motion.div>
            </ResizablePanel>
          </>
        )}
      </ResizablePanelGroup>
    </div>
  );
}
