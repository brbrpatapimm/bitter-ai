import type {
  McpApiResponse,
  McpFormDraft,
  PopularMcpPresetClient,
} from "./types";
import { parseArgsString, parseKeyValueLines } from "./utils";

const JSON_HEADERS = { "Content-Type": "application/json" };

export async function fetchMcpState(localCwd: string): Promise<McpApiResponse | null> {
  const qs = localCwd ? `?cwd=${encodeURIComponent(localCwd)}` : "";
  const res = await fetch(`/api/customizations/mcp${qs}`, { cache: "no-store" });
  if (!res.ok) return null;
  return (await res.json()) as McpApiResponse;
}

export async function postMcpAction(
  payload: Record<string, unknown>
): Promise<{ ok: boolean; data: McpApiResponse }> {
  const res = await fetch("/api/customizations/mcp", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as McpApiResponse;
  return { ok: res.ok, data };
}

export async function patchMcpEnabled(
  id: string,
  enabled: boolean
): Promise<McpApiResponse | null> {
  const res = await fetch("/api/customizations/mcp", {
    method: "PATCH",
    headers: JSON_HEADERS,
    body: JSON.stringify({ id, enabled }),
  });
  if (!res.ok) return null;
  return (await res.json()) as McpApiResponse;
}

export async function deleteMcpServerApi(id: string): Promise<McpApiResponse | null> {
  const res = await fetch(`/api/customizations/mcp?id=${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  if (!res.ok) return null;
  return (await res.json()) as McpApiResponse;
}

export function buildUpsertMcpPayload(
  draft: McpFormDraft,
  editingMcpId: string | null
): Record<string, unknown> {
  const transportFields =
    draft.transport === "stdio"
      ? {
          command: draft.command.trim(),
          args: parseArgsString(draft.args),
          env: parseKeyValueLines(draft.envText),
        }
      : {
          url: draft.url.trim(),
          headers: parseKeyValueLines(draft.headersText),
        };
  return {
    action: "upsert" as const,
    ...(editingMcpId ? { id: editingMcpId } : {}),
    name: draft.name.trim(),
    transport: draft.transport,
    ...transportFields,
    description: draft.desc.trim() || undefined,
  };
}

export function buildPresetUpsertPayload(
  preset: PopularMcpPresetClient
): Record<string, unknown> {
  const transportFields =
    preset.transport === "stdio"
      ? {
          command: preset.command,
          args: preset.args ?? [],
          env: preset.env,
        }
      : {
          url: preset.url,
          headers: preset.headers,
        };
  return {
    action: "upsert",
    id: preset.id,
    name: preset.name,
    transport: preset.transport,
    ...transportFields,
    description: preset.description,
    enabled: true,
  };
}
