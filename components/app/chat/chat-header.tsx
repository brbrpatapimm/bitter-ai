"use client";

import * as React from "react";
import {
  ArrowLeft,
  Download,
  FileText,
  FolderOpen,
  GitBranch,
  Plus,
  Share2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ChatPaneProps } from "./chat-types";

export function useChatHeader(props: ChatPaneProps) {
  const { activeConversation, activeWorkspace, activeModelUsed, messages, localCwd, onRenameConversation } = props;
  const [editingTitle, setEditingTitle] = React.useState(false);
  const [titleDraft, setTitleDraft] = React.useState("");
  const teamImportInputRef = React.useRef<HTMLInputElement | null>(null);

  const buildChatMarkdownTranscript = React.useCallback(() => {
    const title = activeConversation?.title || "Bitter AI Session";
    const wsName = activeWorkspace?.name || "Workspace";
    const header = [
      `# ${title}`,
      ``,
      `- **Workspace**: ${wsName}`,
      `- **Exported**: ${new Date().toISOString()}`,
      activeModelUsed ? `- **Model**: \`${activeModelUsed}\`` : "",
      ``,
      `---`,
      ``,
    ]
      .filter(Boolean)
      .join("\n");

    const body = messages
      .map((m) => {
        const speaker = m.role === "user" ? "## User" : "## Bitter AI";
        const meta = m.model_used ? ` *(${m.model_used})*` : "";
        return `${speaker}${meta}\n\n${m.content || "(tool activity)"}`;
      })
      .join("\n\n---\n\n");

    return `${header}${body}\n`;
  }, [activeConversation?.title, activeWorkspace?.name, activeModelUsed, messages]);

  const handleExportChatMarkdown = React.useCallback(() => {
    const md = buildChatMarkdownTranscript();
    const slug = (activeConversation?.title || "bitter-chat")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slug || "bitter-chat"}.md`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("Exported chat as Markdown");
  }, [buildChatMarkdownTranscript, activeConversation?.title]);

  const handleCopyShareableTranscript = React.useCallback(async () => {
    try {
      await navigator.clipboard.writeText(buildChatMarkdownTranscript());
      toast.success("Copied shareable Markdown transcript");
    } catch {
      toast.error("Failed to copy transcript");
    }
  }, [buildChatMarkdownTranscript]);

  const handleExportTeamBundle = React.useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (localCwd) params.set("cwd", localCwd);
      if (activeWorkspace?.name) params.set("workspaceName", activeWorkspace.name);
      const res = await fetch(`/api/team-bundle?${params.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) {
        toast.error("Failed to export team config bundle");
        return;
      }
      const bundle = await res.json();
      const blob = new Blob([JSON.stringify(bundle, null, 2)], {
        type: "application/json;charset=utf-8",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "bitter-team.json";
      a.click();
      URL.revokeObjectURL(url);
      toast.success(
        `Exported team bundle (${bundle.rules?.length ?? 0} rules · ${bundle.mcpServers?.length ?? 0} MCP · ${bundle.skills?.length ?? 0} skills)`
      );
    } catch {
      toast.error("Failed to export team bundle");
    }
  }, [localCwd, activeWorkspace?.name]);

  const handleImportTeamBundleFile = React.useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      try {
        const raw = await file.text();
        const bundle = JSON.parse(raw);
        const res = await fetch("/api/team-bundle", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            cwd: localCwd || undefined,
            bundle,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          toast.error(data.error || "Invalid team bundle file");
          return;
        }
        toast.success(
          `Imported team config (${data.importedRules?.length ?? 0} rules, ${data.importedMcp?.length ?? 0} new MCP servers)`
        );
      } catch {
        toast.error("Could not parse team bundle JSON");
      }
    },
    [localCwd]
  );

  const commitHeaderRename = async () => {
    setEditingTitle(false);
    if (!activeConversation || !titleDraft.trim()) return;
    await onRenameConversation(activeConversation.id, titleDraft.trim());
  };

  return {
    editingTitle, setEditingTitle, titleDraft, setTitleDraft, teamImportInputRef, commitHeaderRename,
    handleImportTeamBundleFile, handleExportTeamBundle, handleCopyShareableTranscript, handleExportChatMarkdown,
  };
}

export function ChatHeader({ props, header }: { props: ChatPaneProps; header: ReturnType<typeof useChatHeader> }) {
  const { onBackToInbox, activeConversation, isDesktop, terminalMode, localCwd, activeWorkspace, messages, onForkConversation, onNewChat } = props;
  const {
    editingTitle, setEditingTitle, titleDraft, setTitleDraft, teamImportInputRef, commitHeaderRename,
    handleImportTeamBundleFile, handleExportTeamBundle, handleCopyShareableTranscript, handleExportChatMarkdown,
  } = header;
  return (
    <div className="flex h-10 shrink-0 items-center justify-between border-b border-border px-4">
      <div className="flex min-w-0 items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Back to Inbox"
          onClick={onBackToInbox}
        >
          <ArrowLeft className="size-4" />
        </Button>

        {editingTitle && activeConversation ? (
          <Input
            autoFocus
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={commitHeaderRename}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitHeaderRename();
              } else if (e.key === "Escape") {
                setEditingTitle(false);
              }
            }}
            className="h-7 w-56 text-xs"
          />
        ) : (
          <button
            type="button"
            disabled={!activeConversation}
            onClick={() => {
              if (!activeConversation) return;
              setTitleDraft(activeConversation.title);
              setEditingTitle(true);
            }}
            title={activeConversation?.title || "New conversation"}
            className="min-w-0 max-w-[45vw] truncate rounded-md px-1.5 py-0.5 text-[13px] font-medium text-foreground transition-colors hover:bg-secondary/60 disabled:pointer-events-none"
          >
            {activeConversation?.title || "New conversation"}
          </button>
        )}

        <Badge variant="secondary" className="hidden sm:inline-flex">
          <FolderOpen className="size-3" />
          <span>
            {isDesktop && terminalMode === "local"
              ? localCwd.split(/[\\/]/).filter(Boolean).pop() || activeWorkspace.name
              : activeWorkspace.name}
          </span>
        </Badge>
      </div>

      <div className="flex items-center gap-2">
        {activeConversation && messages.length > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Fork conversation"
            title="Fork conversation into a new branch (/fork)"
            onClick={() => void onForkConversation()}
          >
            <GitBranch className="size-4" />
          </Button>
        )}
        <input
          ref={teamImportInputRef}
          type="file"
          accept=".json,application/json"
          onChange={(e) => void handleImportTeamBundleFile(e)}
          className="hidden"
        />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Share and Team Export"
              title="Share / Export chat & Team rules bundle"
            >
              <Share2 className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            <DropdownMenuLabel>Share &amp; Team Collab</DropdownMenuLabel>
            <DropdownMenuItem
              disabled={messages.length === 0}
              onSelect={() => handleExportChatMarkdown()}
            >
              <Download className="size-3.5" />
              <span>Export chat as Markdown</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={messages.length === 0}
              onSelect={() => void handleCopyShareableTranscript()}
            >
              <FileText className="size-3.5" />
              <span>Copy shareable transcript</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void handleExportTeamBundle()}>
              <Download className="size-3.5" />
              <span>Export Team Config (.json)</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => teamImportInputRef.current?.click()}
            >
              <Upload className="size-3.5" />
              <span>Import Team Config (.json)</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="New conversation"
          title="New conversation"
          onClick={onNewChat}
        >
          <Plus className="size-4" />
        </Button>
      </div>
    </div>
  );
}
