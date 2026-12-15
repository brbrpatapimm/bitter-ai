import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getInitialModelsForSsr } from "@/lib/llm";
import { persistWorkspaceFile } from "@/lib/workspace-files";
import { WorkspaceShell } from "@/components/app/workspace-shell";
import type {
  ConversationData,
  ProfileData,
  WorkspaceData,
  WorkspaceFileData,
} from "@/lib/types";

function stripPreviewMarkdown(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[#>*_~\-|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

export default async function AppPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const catalog = getInitialModelsForSsr();
  const [{ data: profileRow }, { data: workspaceRows }, { data: convRows }] =
    await Promise.all([
      supabase
        .from("profiles")
        .select("id, name, avatar_url, default_model, theme")
        .eq("id", user.id)
        .maybeSingle(),
      supabase
        .from("workspaces")
        .select("id, name, created_at")
        .eq("user_id", user.id)
        .order("created_at", { ascending: true }),
      supabase
        .from("conversations")
        .select("id, workspace_id, title, model_preset, created_at, updated_at")
        .eq("user_id", user.id)
        .order("updated_at", { ascending: false }),
    ]);

  let workspaces = (workspaceRows ?? []) as WorkspaceData[];

  if (workspaces.length === 0) {
    const { data: createdWs } = await supabase
      .from("workspaces")
      .insert({ user_id: user.id, name: "Default" })
      .select("id, name, created_at")
      .single();

    if (createdWs) {
      workspaces = [createdWs as WorkspaceData];
      await persistWorkspaceFile(
        supabase,
        user.id,
        createdWs.id,
        "README.md",
        "# Bitter Workspace\n\nWorkspace siap dipakai.\n"
      ).catch(() => null);
      await persistWorkspaceFile(
        supabase,
        user.id,
        createdWs.id,
        "src/index.js",
        'function greet(name) {\n  return `Halo, ${name}`;\n}\n\nconsole.log(greet("Bitter AI"));\n'
      ).catch(() => null);
    }
  }

  let initialFiles: WorkspaceFileData[] = [];
  const rawConversations = (convRows ?? []) as ConversationData[];
  const previewMap = new Map<string, string>();

  const convIds = rawConversations.slice(0, 30).map((c) => c.id);
  const [filesRes, msgsRes] = await Promise.all([
    workspaces[0]
      ? supabase
          .from("files")
          .select("id, workspace_id, path, content, storage_path, updated_at")
          .eq("workspace_id", workspaces[0].id)
          .order("path", { ascending: true })
      : Promise.resolve({ data: null }),
    convIds.length > 0
      ? supabase
          .from("messages")
          .select("conversation_id, role, content, created_at")
          .in("conversation_id", convIds)
          .eq("role", "assistant")
          .order("created_at", { ascending: false })
          .limit(80)
      : Promise.resolve({ data: null }),
  ]);

  if (filesRes.data) {
    initialFiles = filesRes.data as WorkspaceFileData[];
  }

  for (const row of msgsRes.data ?? []) {
    if (!previewMap.has(row.conversation_id) && row.content) {
      const cleaned = stripPreviewMarkdown(row.content);
      if (cleaned) previewMap.set(row.conversation_id, cleaned);
    }
  }

  const conversations: ConversationData[] = rawConversations.map((c) => ({
    ...c,
    last_message_preview: previewMap.get(c.id) ?? null,
  }));

  const profile: ProfileData = (profileRow as ProfileData | null) ?? {
    id: user.id,
    name:
      (user.user_metadata?.full_name as string | undefined) ||
      user.email?.split("@")[0] ||
      "User",
    avatar_url: (user.user_metadata?.avatar_url as string | undefined) ?? null,
    default_model: "balanced",
    theme: "dark",
  };

  return (
    <WorkspaceShell
      initialProfile={profile}
      userEmail={user.email ?? null}
      initialWorkspaces={workspaces}
      initialConversations={conversations}
      initialFiles={initialFiles}
      initialModels={catalog.models}
    />
  );
}
