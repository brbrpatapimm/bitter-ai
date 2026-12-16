import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { validateOutboundHttpUrl } from "@/lib/request-security";
import {
  clearGatewayOverride,
  fetchLiveModels,
  resetModelsCache,
  resolveGatewayConfig,
  saveGatewayOverride,
} from "@/lib/llm";
import {
  detectLocal9Router,
  fetchPresetModels,
  getAutoProviderOrder,
  isCustomProviderId,
  listCloudProviderPublicStatus,
  refreshStoredProviderModels,
  removeCloudProviderConfig,
  saveAutoProviderOrder,
  saveCloudProviderConfig,
  saveCustomCloudProviderConfig,
  savePresetProviderConfig,
  testCustomProviderConnection,
  updateProviderSettingsConfig,
  validateGatewayBaseUrl,
  type CloudProviderId,
} from "@/lib/cloud-providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const builtinProviderIdSchema = z.enum([
  "9router",
  "ollama",
  "lmstudio",
  "openrouter",
  "groq",
  "gemini",
  "nvidia",
  "mistral",
  "cloudflare",
  "deepseek",
  "zai",
  "mimo",
  "minimax",
  "cerebras",
]);

const customProviderIdSchema = z
  .string()
  .trim()
  .refine((v) => isCustomProviderId(v), "Invalid custom provider ID");

const anyProviderIdSchema = z.union([
  builtinProviderIdSchema,
  customProviderIdSchema,
]);

const customProtocolSchema = z.enum(["openai", "anthropic"]);

const customHeadersSchema = z
  .record(z.string().trim().min(1).max(80), z.string().trim().min(1).max(400))
  .optional();

const manualModelsSchema = z
  .array(z.string().trim().min(1).max(160))
  .max(40)
  .optional();

const selectedModelsSchema = z
  .array(z.string().trim().min(1).max(160))
  .max(120)
  .optional();

const optionalBaseUrlSchema = z
  .string()
  .trim()
  .max(300)
  .refine(
    (v) => v === "" || /^https?:\/\/.+/i.test(v),
    "Base URL must start with http:// or https://"
  )
  .optional();

const requiredHttpBaseUrlSchema = z
  .string()
  .trim()
  .max(300)
  .refine(
    (v) => /^https?:\/\/.+/i.test(v),
    "Base URL must start with http:// or https://"
  );

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save_override"),
    baseUrl: z.string().trim().url().max(300),
    apiKey: z.string().trim().max(400).default(""),
  }),
  z.object({
    action: z.literal("reset_override"),
  }),
  z.object({
    action: z.literal("test_connection"),
  }),
  z.object({
    action: z.literal("detect_9router"),
  }),
  z.object({
    action: z.literal("fetch_preset_models"),
    id: z.string().trim().max(64).optional(),
    protocol: customProtocolSchema.default("openai"),
    baseUrl: requiredHttpBaseUrlSchema,
    apiKey: z.string().trim().max(400).optional(),
    accountId: z.string().trim().max(120).optional(),
    customHeaders: customHeadersSchema,
  }),
  z.object({
    action: z.literal("save_preset_provider"),
    id: builtinProviderIdSchema,
    apiKey: z.string().trim().max(400).optional(),
    clearApiKey: z.boolean().optional(),
    enabled: z.boolean().optional(),
    baseUrl: optionalBaseUrlSchema,
    accountId: z.string().trim().max(120).optional(),
    protocol: customProtocolSchema.optional(),
    selectedModels: selectedModelsSchema,
    lastFetchedModels: selectedModelsSchema,
    includeInAutoPool: z.boolean().optional(),
    maxConcurrency: z.number().int().min(1).max(16).optional(),
    customHeaders: customHeadersSchema,
  }),
  z.object({
    action: z.literal("refresh_provider_models"),
    id: anyProviderIdSchema,
  }),
  z.object({
    action: z.literal("reorder_auto_providers"),
    order: z.array(anyProviderIdSchema).max(40),
  }),
  z.object({
    action: z.literal("update_provider_settings"),
    id: anyProviderIdSchema,
    enabled: z.boolean().optional(),
    includeInAutoPool: z.boolean().optional(),
    maxConcurrency: z.number().int().min(1).max(16).optional(),
  }),
  z.object({
    action: z.literal("save_cloud_provider"),
    id: builtinProviderIdSchema,
    apiKey: z.string().trim().max(400).optional(),
    enabled: z.boolean().optional(),
    baseUrl: optionalBaseUrlSchema,
  }),
  z.object({
    action: z.literal("remove_cloud_provider"),
    id: anyProviderIdSchema,
  }),
  z.object({
    action: z.literal("save_custom_provider"),
    id: customProviderIdSchema.optional(),
    name: z.string().trim().min(1).max(60),
    protocol: customProtocolSchema.default("openai"),
    baseUrl: requiredHttpBaseUrlSchema,
    apiKey: z.string().trim().max(400).optional(),
    clearApiKey: z.boolean().optional(),
    enabled: z.boolean().optional(),
    manualModels: manualModelsSchema,
    selectedModels: selectedModelsSchema,
    lastFetchedModels: selectedModelsSchema,
    includeInAutoPool: z.boolean().optional(),
    maxConcurrency: z.number().int().min(1).max(16).optional(),
    customHeaders: customHeadersSchema,
  }),
  z.object({
    action: z.literal("test_custom_provider"),
    protocol: customProtocolSchema.default("openai"),
    baseUrl: requiredHttpBaseUrlSchema,
    apiKey: z.string().trim().max(400).optional(),
    customHeaders: customHeadersSchema,
  }),
]);

async function buildGatewayPayload(forceRefresh = false) {
  const cfg = resolveGatewayConfig();
  const live = await fetchLiveModels(forceRefresh);
  const readyCount = live.models.filter(
    (m) => m.available !== false && m.executionStatus !== "exhausted"
  ).length;

  return {
    mode: cfg.mode,
    baseUrl: cfg.baseUrl,
    dashboardUrl: cfg.dashboardUrl,
    managedByBitter: cfg.managedByBitter,
    hasCustomOverride: cfg.hasCustomOverride,
    connected: live.live,
    readyModelsCount: readyCount,
    totalModelsCount: live.models.length,
    autoOrder: getAutoProviderOrder(),
    cloudProviders: listCloudProviderPublicStatus(),
  };
}

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }
  return NextResponse.json(await buildGatewayPayload(false));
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
    return NextResponse.json(
      { error: "Invalid gateway request", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  if (parsed.data.action === "save_override") {
    try {
      const safeUrl = validateGatewayBaseUrl(parsed.data.baseUrl, "openai");
      saveGatewayOverride(safeUrl, parsed.data.apiKey);
      return NextResponse.json(await buildGatewayPayload(true));
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Invalid gateway URL" },
        { status: 400 }
      );
    }
  }

  if (parsed.data.action === "reset_override") {
    clearGatewayOverride();
    return NextResponse.json(await buildGatewayPayload(true));
  }

  if (parsed.data.action === "detect_9router") {
    return NextResponse.json(await detectLocal9Router());
  }

  if (parsed.data.action === "fetch_preset_models") {
    if (parsed.data.baseUrl) {
      const check = validateOutboundHttpUrl(parsed.data.baseUrl, { allowLoopbackInDesktop: true });
      if (!check.ok) {
        return NextResponse.json({ error: check.error || "Invalid provider URL" }, { status: 400 });
      }
    }
    const result = await fetchPresetModels({
      id: parsed.data.id,
      protocol: parsed.data.protocol,
      baseUrl: parsed.data.baseUrl,
      apiKey: parsed.data.apiKey,
      accountId: parsed.data.accountId,
      customHeaders: parsed.data.customHeaders,
    });
    return NextResponse.json(result);
  }

  if (parsed.data.action === "save_preset_provider") {
    try {
      const presetData = parsed.data;
      const existingProvider = listCloudProviderPublicStatus().find((p) => p.id === presetData.id);
      const baseUrlChanged =
        typeof presetData.baseUrl === "string" &&
        presetData.baseUrl.trim().length > 0 &&
        existingProvider?.baseUrl &&
        existingProvider.baseUrl.trim().replace(/\/+$/, "") !== presetData.baseUrl.trim().replace(/\/+$/, "");
      const saved = savePresetProviderConfig({
        id: presetData.id,
        apiKey: presetData.apiKey,
        // Prevent exfiltrating stored API key by swapping baseUrl without supplying a new key
        clearApiKey: presetData.clearApiKey || (Boolean(baseUrlChanged) && !presetData.apiKey?.trim()),
        enabled: presetData.enabled,
        baseUrl: parsed.data.baseUrl,
        accountId: parsed.data.accountId,
        protocol: parsed.data.protocol,
        selectedModels: parsed.data.selectedModels,
        lastFetchedModels: parsed.data.lastFetchedModels,
        includeInAutoPool: parsed.data.includeInAutoPool,
        maxConcurrency: parsed.data.maxConcurrency,
        customHeaders: parsed.data.customHeaders,
      });
      resetModelsCache();
      return NextResponse.json({
        ...(await buildGatewayPayload(true)),
        savedProvider: saved.provider,
      });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Failed to save provider" },
        { status: 400 }
      );
    }
  }

  if (parsed.data.action === "refresh_provider_models") {
    try {
      const refreshed = await refreshStoredProviderModels(
        parsed.data.id as CloudProviderId
      );
      resetModelsCache();
      return NextResponse.json({
        ...(await buildGatewayPayload(true)),
        refreshed: {
          id: parsed.data.id,
          ok: refreshed.ok,
          count: refreshed.count,
          message: refreshed.message,
        },
      });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Refresh failed" },
        { status: 400 }
      );
    }
  }

  if (parsed.data.action === "reorder_auto_providers") {
    saveAutoProviderOrder(parsed.data.order);
    resetModelsCache();
    return NextResponse.json(await buildGatewayPayload(true));
  }

  if (parsed.data.action === "update_provider_settings") {
    try {
      updateProviderSettingsConfig({
        id: parsed.data.id as CloudProviderId,
        enabled: parsed.data.enabled,
        includeInAutoPool: parsed.data.includeInAutoPool,
        maxConcurrency: parsed.data.maxConcurrency,
      });
      resetModelsCache();
      return NextResponse.json(await buildGatewayPayload(true));
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Failed to update provider" },
        { status: 400 }
      );
    }
  }

  if (parsed.data.action === "save_cloud_provider") {
    try {
      const cloudData = parsed.data;
      if (cloudData.baseUrl && cloudData.baseUrl.trim()) {
        const urlCheck = validateOutboundHttpUrl(cloudData.baseUrl, { allowLoopbackInDesktop: true });
        if (!urlCheck.ok) {
          return NextResponse.json({ error: urlCheck.error || "Invalid provider URL" }, { status: 400 });
        }
      }
      const existingCloud = listCloudProviderPublicStatus().find((p) => p.id === cloudData.id);
      const baseUrlChanged =
        typeof cloudData.baseUrl === "string" &&
        cloudData.baseUrl.trim().length > 0 &&
        existingCloud?.baseUrl &&
        existingCloud.baseUrl.trim().replace(/\/+$/, "") !== cloudData.baseUrl.trim().replace(/\/+$/, "");
      if (baseUrlChanged && !cloudData.apiKey?.trim()) {
        return NextResponse.json(
          { error: "Changing provider baseUrl requires re-entering the API key." },
          { status: 400 }
        );
      }
      saveCloudProviderConfig({
        id: cloudData.id,
        apiKey: cloudData.apiKey,
        enabled: cloudData.enabled,
        baseUrl: cloudData.baseUrl,
      });
      resetModelsCache();
      return NextResponse.json(await buildGatewayPayload(true));
    } catch (err) {
      return NextResponse.json(
        {
          error:
            err instanceof Error ? err.message : "Failed to save cloud provider",
        },
        { status: 400 }
      );
    }
  }

  if (parsed.data.action === "remove_cloud_provider") {
    removeCloudProviderConfig(parsed.data.id as CloudProviderId);
    resetModelsCache();
    return NextResponse.json(await buildGatewayPayload(true));
  }

  if (parsed.data.action === "save_custom_provider") {
    try {
      const customData = parsed.data;
      if (customData.baseUrl && customData.baseUrl.trim()) {
        const urlCheck = validateOutboundHttpUrl(customData.baseUrl, { allowLoopbackInDesktop: true });
        if (!urlCheck.ok) {
          return NextResponse.json({ error: urlCheck.error || "Invalid custom provider URL" }, { status: 400 });
        }
      }
      const existingCustom = customData.id
        ? listCloudProviderPublicStatus().find((p) => p.id === customData.id)
        : undefined;
      const baseUrlChanged =
        typeof customData.baseUrl === "string" &&
        customData.baseUrl.trim().length > 0 &&
        existingCustom?.baseUrl &&
        existingCustom.baseUrl.trim().replace(/\/+$/, "") !== customData.baseUrl.trim().replace(/\/+$/, "");
      const saved = saveCustomCloudProviderConfig({
        id: customData.id,
        name: customData.name,
        protocol: customData.protocol,
        baseUrl: customData.baseUrl,
        apiKey: customData.apiKey,
        clearApiKey: customData.clearApiKey || (Boolean(baseUrlChanged) && !customData.apiKey?.trim()),
        enabled: customData.enabled,
        manualModels: customData.manualModels,
        selectedModels: customData.selectedModels,
        lastFetchedModels: customData.lastFetchedModels,
        includeInAutoPool: customData.includeInAutoPool,
        maxConcurrency: customData.maxConcurrency,
        customHeaders: customData.customHeaders,
      });
      resetModelsCache();
      return NextResponse.json({
        ...(await buildGatewayPayload(true)),
        savedProvider: saved.provider,
      });
    } catch (err) {
      return NextResponse.json(
        {
          error:
            err instanceof Error ? err.message : "Failed to save custom provider",
        },
        { status: 400 }
      );
    }
  }

  if (parsed.data.action === "test_custom_provider") {
    const urlCheck = validateOutboundHttpUrl(parsed.data.baseUrl, { allowLoopbackInDesktop: true });
    if (!urlCheck.ok) {
      return NextResponse.json({ ok: false, error: urlCheck.error || "Invalid custom provider URL" }, { status: 400 });
    }
    const result = await testCustomProviderConnection({
      protocol: parsed.data.protocol,
      baseUrl: parsed.data.baseUrl,
      apiKey: parsed.data.apiKey,
      customHeaders: parsed.data.customHeaders,
    });
    return NextResponse.json(result);
  }

  return NextResponse.json(await buildGatewayPayload(true));
}
