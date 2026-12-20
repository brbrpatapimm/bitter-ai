import "server-only";
import OpenAI from "openai";
import { createAnthropicCompatibleOpenAIClient } from "@/lib/anthropic-compat";
import {
  createCliProviderOpenAIClient,
  type CliProviderKind,
} from "@/lib/cli-provider-compat";
import {
  listCloudProviderConfigs,
  parseNamespacedModelId,
} from "@/lib/cloud-providers";
import { getProviderEnvMap } from "@/lib/providers-hub";
import { readAgentPreferences } from "@/lib/agent-context";
import { resolveLocalEngineEndpoint } from "@/lib/local-llm-hub";
import { getFreeLlmClient, resolveGatewayConfig } from "@/lib/llm/gateway";

export interface ResolvedModelClient {
  client: OpenAI;
  upstreamModel: string;
  providerId: string;
  providerName: string;
  apiKey: string;
  maxConcurrency: number;
  providerTier: "local" | "free" | "paid" | "custom";
}

function resolveCliProviderClient(modelId: string): ResolvedModelClient | null {
  const cliPrefixMatch = modelId.match(/^(antigravity|gemini-cli|claude-cli|codex-cli)::(.+)$/i);
  if (!cliPrefixMatch) return null;
  const kind = cliPrefixMatch[1].toLowerCase() as CliProviderKind;
  const rawCliModel = cliPrefixMatch[2].trim();
  const hubId =
    kind === "antigravity" || kind === "gemini-cli"
      ? "gemini"
      : kind === "claude-cli"
        ? "claude"
        : "chatgpt";
  const providerName =
    kind === "antigravity" || kind === "gemini-cli"
      ? "Gemini"
      : kind === "claude-cli"
        ? "Claude"
        : "ChatGPT";
  return {
    client: createCliProviderOpenAIClient({ kind, extraEnv: getProviderEnvMap(hubId) }),
    upstreamModel: rawCliModel,
    providerId: kind,
    providerName,
    apiKey: "",
    maxConcurrency: kind === "antigravity" ? 5 : 3,
    providerTier: "local",
  };
}

export function getClientForModel(modelId: string): ResolvedModelClient {
  const localEngine = resolveLocalEngineEndpoint(modelId, readAgentPreferences().customLocalLlmUrl);
  if (localEngine) {
    return {
      client: new OpenAI({ baseURL: localEngine.baseUrl, apiKey: "local-offline", maxRetries: 0 }),
      upstreamModel: localEngine.upstreamModel,
      providerId: `local-${localEngine.kind}`,
      providerName: localEngine.name,
      apiKey: "",
      maxConcurrency: 2,
      providerTier: "local",
    };
  }

  const cliClient = resolveCliProviderClient(modelId);
  if (cliClient) return cliClient;

  const { providerId, rawModelId } = parseNamespacedModelId(modelId);
  if (providerId !== "freellmapi") {
    const providerCfg = listCloudProviderConfigs().find(
      (p) => p.id === providerId && p.enabled && p.connected
    );
    if (providerCfg) {
      if (providerCfg.protocol === "anthropic") {
        return {
          client: createAnthropicCompatibleOpenAIClient({
            baseUrl: providerCfg.baseUrl,
            apiKey: providerCfg.apiKey,
            customHeaders: providerCfg.customHeaders,
          }),
          upstreamModel: rawModelId,
          providerId: providerCfg.id,
          providerName: providerCfg.name,
          apiKey: providerCfg.apiKey,
          maxConcurrency: providerCfg.maxConcurrency,
          providerTier: providerCfg.category,
        };
      }

      const defaultHeaders: Record<string, string> = {
        ...(providerCfg.id === "openrouter"
          ? { "HTTP-Referer": "https://bitter.ai", "X-Title": "Bitter AI" }
          : {}),
        ...(providerCfg.customHeaders ?? {}),
      };
      return {
        client: new OpenAI({
          baseURL: providerCfg.baseUrl,
          apiKey: providerCfg.apiKey || "local",
          maxRetries: 0,
          ...(Object.keys(defaultHeaders).length > 0 ? { defaultHeaders } : {}),
        }),
        upstreamModel: rawModelId,
        providerId: providerCfg.id,
        providerName: providerCfg.name,
        apiKey: providerCfg.apiKey,
        maxConcurrency: providerCfg.maxConcurrency,
        providerTier: providerCfg.category,
      };
    }
  }

  const primaryCfg = resolveGatewayConfig();
  return {
    client: getFreeLlmClient(),
    upstreamModel: rawModelId,
    providerId: "freellmapi",
    providerName: primaryCfg.mode === "custom" ? "Custom Gateway" : "FreeLLMAPI",
    apiKey: primaryCfg.apiKey,
    maxConcurrency: 6,
    providerTier: primaryCfg.mode === "custom" ? "custom" : "local",
  };
}
