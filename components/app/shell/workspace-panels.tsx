"use client";

import * as React from "react";
import { motion } from "motion/react";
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
  sidebar: ReactNode;
  main: ReactNode;
  editor: ReactNode;
}

export function WorkspacePanels({
  settingsOpen,
  showSidebar,
  showEditor,
  sidebar,
  main,
  editor,
}: WorkspacePanelsProps) {
  const [mountEditor, setMountEditor] = React.useState(showEditor);
  const [closingEditor, setClosingEditor] = React.useState(false);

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

  return (
    <div className={cn("min-h-0 flex-1 overflow-hidden", settingsOpen && "hidden")}>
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
            <ResizableHandle id="bitter-handle-sidebar" />
          </>
        )}

        <ResizablePanel
          id="bitter-panel-main"
          order={2}
          defaultSize={mountEditor ? 57 : 81}
          minSize={32}
          className="h-full min-h-0 overflow-hidden"
        >
          {main}
        </ResizablePanel>

        {mountEditor && (
          <>
            <ResizableHandle id="bitter-handle-editor" />
            <ResizablePanel
              id="bitter-panel-editor"
              order={3}
              defaultSize={28}
              minSize={20}
              maxSize={52}
              className="h-full min-h-0 overflow-hidden"
            >
              <motion.div
                initial={{ opacity: 0, x: 34, scale: 0.985 }}
                animate={
                  closingEditor
                    ? {
                        opacity: 0,
                        x: 22,
                        scale: 0.99,
                        transition: { duration: 0.16, ease: [0.4, 0, 1, 1] },
                      }
                    : {
                        opacity: 1,
                        x: 0,
                        scale: 1,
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
