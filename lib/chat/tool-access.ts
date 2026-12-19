import { PRIVACY_BLOCKED_WEB_TOOLS } from "@/lib/token-optimizer";

export function isToolAllowedForTurn(
  name: string,
  allowedNames: ReadonlySet<string>,
  localOnlyPrivacyMode: boolean,
): boolean {
  return allowedNames.has(name) &&
    (!localOnlyPrivacyMode || !PRIVACY_BLOCKED_WEB_TOOLS.has(name));
}
