import { cn } from "@/lib/utils";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";

import type { ReactNode } from "react";

interface WorkspacePanelsProps {
  settingsOpen: boolean;
  showSidebar: boolean;
  showEditor: boolean;
  sidebar: ReactNode;
  main: ReactNode;
  editor: ReactNode;
}

export function WorkspacePanels({ settingsOpen, showSidebar, showEditor, sidebar, main, editor }: WorkspacePanelsProps) {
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
          defaultSize={showEditor ? 57 : 81}
          minSize={32}
          className="h-full min-h-0 overflow-hidden"
        >
          {main}
        </ResizablePanel>

        {showEditor && (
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
              {editor}
            </ResizablePanel>
          </>
        )}
      </ResizablePanelGroup>
    </div>
  );
}
