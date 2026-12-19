import * as React from "react";
import { invokeTauri, isTauriDesktop } from "@/lib/tauri";
import type { TerminalEntry } from "@/components/app/terminal-panel";
import type { CommandRequest } from "@/lib/types";

import type { useShellPanels } from "./use-shell-panels";
import type { useDesktopWorkspace } from "./use-desktop-workspace";
import type { useWorkspacesState } from "./use-workspaces-state";
import type { useConversationsState } from "./use-conversations-state";

interface TerminalActionsOptions {
  presentation: Pick<ReturnType<typeof useShellPanels>, "setShowEditor" | "setRightTab">;
  desktop: Pick<ReturnType<typeof useDesktopWorkspace>, "isDesktop" | "terminalMode" | "localCwd" | "setLocalCwd">;
  workspace: Pick<ReturnType<typeof useWorkspacesState>, "activeWorkspaceId">;
  conversation: Pick<ReturnType<typeof useConversationsState>, "setMessages">;
}

export function useTerminalActions({
  presentation,
  desktop,
  workspace,
  conversation,
}: TerminalActionsOptions) {
  const { setShowEditor, setRightTab } = presentation;
  const { isDesktop, terminalMode, localCwd, setLocalCwd } = desktop;
  const { activeWorkspaceId } = workspace;
  const { setMessages } = conversation;

  const [terminalEntries, setTerminalEntries] = React.useState<TerminalEntry[]>([]);
  const [runningCommand, setRunningCommand] = React.useState(false);

  const handleCommandAction = async (
    messageId: string,
    req: CommandRequest,
    deny = false
  ) => {
    if (!deny) {
      setShowEditor(true);
      setRightTab("terminal");
    }
    setRunningCommand(true);
    try {
      let output = "";
      let exitCode = 0;

      if (!deny && isDesktop && terminalMode === "local" && isTauriDesktop()) {
        const localRes = await invokeTauri<{
          output: string;
          exitCode: number;
          cwd: string;
        }>("run_local_command", { command: req.command, cwd: localCwd });
        output = localRes.output ?? "";
        exitCode = localRes.exitCode ?? 0;
        if (localRes.cwd) setLocalCwd(localRes.cwd);

        await fetch("/api/terminal/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            workspaceId: activeWorkspaceId,
            command: req.command,
            messageId,
            requestId: req.id,
            recordOnly: true,
            output,
            exitCode,
          }),
        }).catch(() => { });
      } else {
        const res = await fetch("/api/terminal/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            workspaceId: activeWorkspaceId,
            command: req.command,
            messageId,
            requestId: req.id,
            deny,
          }),
        });
        const data = await res.json();
        output = data.output ?? "";
        exitCode = data.exitCode ?? 0;
      }

      if (!deny) {
        setTerminalEntries((prev) => [
          ...prev,
          {
            id: `${req.id}_${Date.now()}`,
            command: req.command,
            output,
            exitCode,
          },
        ]);
      }

      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== messageId || !Array.isArray(m.tool_calls)) return m;
          return {
            ...m,
            tool_calls: m.tool_calls.map((t) =>
              t.id === req.id && t.kind === "run_command"
                ? {
                  ...t,
                  status: deny ? "denied" : "executed",
                  output,
                  exitCode,
                }
                : t
            ),
          };
        })
      );
    } finally {
      setRunningCommand(false);
    }
  };

  const handleRunTerminalCommand = async (command: string) => {
    setRunningCommand(true);
    try {
      if (isDesktop && terminalMode === "local" && isTauriDesktop()) {
        const localRes = await invokeTauri<{
          output: string;
          exitCode: number;
          cwd: string;
        }>("run_local_command", { command, cwd: localCwd });
        if (localRes.cwd) setLocalCwd(localRes.cwd);
        setTerminalEntries((prev) => [
          ...prev,
          {
            id: `term_${Date.now()}`,
            command,
            output: localRes.output ?? "",
            exitCode: localRes.exitCode ?? 0,
          },
        ]);
        return;
      }

      const res = await fetch("/api/terminal/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: activeWorkspaceId, command }),
      });
      const data = await res.json();
      setTerminalEntries((prev) => [
        ...prev,
        {
          id: `term_${Date.now()}`,
          command,
          output: data.output ?? "",
          exitCode: data.exitCode ?? 0,
        },
      ]);
    } finally {
      setRunningCommand(false);
    }
  };

  const handleClearTerminal = () => {
    setTerminalEntries([]);
  };

  return {
    terminalEntries,
    setTerminalEntries,
    runningCommand,
    handleCommandAction,
    handleRunTerminalCommand,
    handleClearTerminal,
  };
}
