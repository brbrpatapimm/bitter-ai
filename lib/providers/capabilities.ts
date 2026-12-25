export interface ProviderToolCapability {
  providerId: string;
  supportsNativeTools: boolean;
  requiresXmlBridge: boolean;
  toolProtocol: "native_json" | "xml_bridge";
}

const HEADLESS_CLI_XML_PROVIDERS = new Set([
  "antigravity",
  "gemini-cli",
  "claude-cli",
  "codex-cli",
]);

/**
 * Resolves tool-calling protocol capability per model/provider.
 * Always prioritizes native JSON function calling when supported; restricts the
 * XML `<tool_call>` bridge strictly to headless CLI providers lacking native tools.
 */
export function resolveProviderToolCapability(modelId: string): ProviderToolCapability {
  const raw = (modelId || "").trim();
  const sepIdx = raw.indexOf("::");
  const providerId = sepIdx > 0 ? raw.slice(0, sepIdx).toLowerCase() : "openai-compat";
  const isHeadlessCli = HEADLESS_CLI_XML_PROVIDERS.has(providerId);

  return {
    providerId,
    supportsNativeTools: !isHeadlessCli,
    requiresXmlBridge: isHeadlessCli,
    toolProtocol: isHeadlessCli ? "xml_bridge" : "native_json",
  };
}
