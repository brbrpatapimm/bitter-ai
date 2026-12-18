import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { isDangerousEnvVarName } from "@/lib/request-security";
import { resetModelsCache } from "@/lib/llm";
import {
  cancelAgyLoginFlow,
  checkHubProviderUpdates,
  connectHubProviderWithApiKey,
  deleteHubProviderEnvVar,
  disconnectHubProvider,
  getAgyLoginFlowState,
  importLocalProviderCredentials,
  installHubProviderCli,
  launchCodexDesktopApp,
  launchHubProviderCliLogin,
  listProvidersHubStatus,
  pollCodexDesktopLoginFlow,
  pollCopilotOAuthDeviceFlow,
  saveGoogleOAuthAppConfig,
  saveHubProviderEnvVar,
  setDefaultHubProvider,
  setHubProviderEnabled,
  startAgyLoginFlow,
  startCodexDesktopLoginFlow,
  startCopilotOAuthDeviceFlow,
  startGoogleOAuthFlow,
  startOpenRouterOAuthFlow,
  toggleHubProviderModelVisibility,
  warmAgyMetadata,
} from "@/lib/providers-hub";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("set_default"),
    id: z.string().trim().min(1).max(48),
  }),
  z.object({
    action: z.literal("toggle_enabled"),
    id: z.string().trim().min(1).max(48),
    enabled: z.boolean(),
  }),
  z.object({
    action: z.literal("connect_api_key"),
    id: z.string().trim().min(1).max(48),
    apiKey: z.string().trim().min(1).max(400),
    baseUrl: z.string().trim().max(300).optional(),
    protocol: z.enum(["openai", "anthropic"]).optional(),
  }),
  z.object({
    action: z.literal("disconnect"),
    id: z.string().trim().min(1).max(48),
  }),
  z.object({
    action: z.literal("start_copilot_oauth"),
  }),
  z.object({
    action: z.literal("poll_copilot_oauth"),
    deviceCode: z.string().trim().min(4).max(200),
  }),
  z.object({
    action: z.literal("save_google_oauth_app"),
    clientId: z.string().trim().min(1).max(300),
    clientSecret: z.string().trim().max(300).optional(),
    projectId: z.string().trim().max(120).optional(),
  }),
  z.object({
    action: z.literal("start_google_oauth"),
  }),
  z.object({
    action: z.literal("start_openrouter_oauth"),
  }),
  z.object({
    action: z.literal("import_local_auth"),
    id: z.string().trim().min(1).max(48),
  }),
  z.object({
    action: z.literal("install_cli"),
    id: z.string().trim().min(1).max(48),
  }),
  z.object({
    action: z.literal("launch_cli_login"),
    id: z.string().trim().min(1).max(48),
  }),
  z.object({
    action: z.literal("check_updates"),
    id: z.string().trim().min(1).max(48),
  }),
  z.object({
    action: z.literal("save_env_var"),
    id: z.string().trim().min(1).max(48),
    key: z.string().trim().min(1).max(64),
    value: z.string().max(1000),
  }),
  z.object({
    action: z.literal("delete_env_var"),
    id: z.string().trim().min(1).max(48),
    key: z.string().trim().min(1).max(64),
  }),
  z.object({
    action: z.literal("start_agy_login"),
    forceRelogin: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("cancel_agy_login"),
  }),
  z.object({
    action: z.literal("poll_agy_login"),
  }),
  z.object({
    action: z.literal("start_codex_desktop_login"),
    forceRelogin: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("poll_codex_desktop_login"),
    prevMtimeMs: z.number().optional(),
  }),
  z.object({
    action: z.literal("open_codex_desktop"),
  }),
  z.object({
    action: z.literal("toggle_model_visibility"),
    id: z.string().trim().min(1).max(48),
    modelId: z.string().trim().min(1).max(160),
    visible: z.boolean(),
  }),
]);

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }
  await warmAgyMetadata();
  return NextResponse.json(listProvidersHubStatus());
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid provider request" }, { status: 400 });
  }

  try {
    const data = parsed.data;
    if (data.action === "set_default") {
      return NextResponse.json(setDefaultHubProvider(data.id));
    }

    if (data.action === "toggle_enabled") {
      const hub = setHubProviderEnabled(data.id, data.enabled);
      resetModelsCache();
      return NextResponse.json(hub);
    }

    if (data.action === "check_updates") {
      return NextResponse.json(await checkHubProviderUpdates(data.id));
    }

    if (data.action === "save_env_var") {
      if (isDangerousEnvVarName(data.key)) {
        return NextResponse.json(
          { error: `Environment variable "${data.key}" is restricted for security.` },
          { status: 400 }
        );
      }
      return NextResponse.json({
        ok: true,
        hub: saveHubProviderEnvVar({
          id: data.id,
          key: data.key,
          value: data.value,
        }),
      });
    }

    if (data.action === "delete_env_var") {
      return NextResponse.json({
        ok: true,
        hub: deleteHubProviderEnvVar({ id: data.id, key: data.key }),
      });
    }

    if (data.action === "connect_api_key") {
      const res = await connectHubProviderWithApiKey({
        id: data.id,
        apiKey: data.apiKey,
        baseUrl: data.baseUrl,
        protocol: data.protocol,
      });
      if (res.ok) resetModelsCache();
      return NextResponse.json(res);
    }

    if (data.action === "disconnect") {
      // Disconnect only inside Bitter AI so the user's main Antigravity desktop app stays signed in
      const hub = disconnectHubProvider(data.id);
      resetModelsCache();
      return NextResponse.json(hub);
    }

    if (data.action === "start_copilot_oauth") {
      return NextResponse.json(await startCopilotOAuthDeviceFlow());
    }

    if (data.action === "poll_copilot_oauth") {
      const res = await pollCopilotOAuthDeviceFlow(data.deviceCode);
      if (res.status === "connected") resetModelsCache();
      return NextResponse.json(res);
    }

    if (data.action === "save_google_oauth_app") {
      return NextResponse.json({
        ok: true,
        hub: saveGoogleOAuthAppConfig({
          clientId: data.clientId,
          clientSecret: data.clientSecret,
          projectId: data.projectId,
        }),
      });
    }

    if (data.action === "start_google_oauth") {
      const origin = new URL(request.url).origin;
      return NextResponse.json(startGoogleOAuthFlow(origin));
    }

    if (data.action === "start_openrouter_oauth") {
      const origin = new URL(request.url).origin;
      return NextResponse.json(startOpenRouterOAuthFlow(origin));
    }

    if (data.action === "import_local_auth") {
      const res = await importLocalProviderCredentials(data.id);
      if (res.ok) resetModelsCache();
      return NextResponse.json(res);
    }

    if (data.action === "install_cli") {
      return NextResponse.json(await installHubProviderCli(data.id));
    }

    if (data.action === "launch_cli_login") {
      return NextResponse.json(launchHubProviderCliLogin(data.id));
    }

    if (data.action === "start_agy_login") {
      return NextResponse.json(
        startAgyLoginFlow({ forceRelogin: Boolean(data.forceRelogin) })
      );
    }

    if (data.action === "cancel_agy_login") {
      return NextResponse.json(cancelAgyLoginFlow());
    }

    if (data.action === "poll_agy_login") {
      const state = getAgyLoginFlowState();
      if (state.status === "connected") {
        await warmAgyMetadata();
        resetModelsCache();
        return NextResponse.json({
          ...state,
          hub: listProvidersHubStatus(),
        });
      }
      return NextResponse.json(state);
    }

    if (data.action === "start_codex_desktop_login") {
      const res = startCodexDesktopLoginFlow({
        forceRelogin: Boolean(data.forceRelogin),
      });
      if (res.status === "connected") resetModelsCache();
      return NextResponse.json(res);
    }

    if (data.action === "poll_codex_desktop_login") {
      const res = pollCodexDesktopLoginFlow({
        prevMtimeMs: data.prevMtimeMs,
      });
      if (res.status === "connected") resetModelsCache();
      return NextResponse.json(res);
    }

    if (data.action === "open_codex_desktop") {
      return NextResponse.json(launchCodexDesktopApp());
    }

    if (data.action === "toggle_model_visibility") {
      const hub = await toggleHubProviderModelVisibility({
        id: data.id,
        modelId: data.modelId,
        visible: data.visible,
      });
      resetModelsCache();
      return NextResponse.json(hub);
    }

    return NextResponse.json(listProvidersHubStatus());
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Provider action failed" },
      { status: 400 }
    );
  }
}
