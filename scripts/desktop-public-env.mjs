import { parseEnv } from "node:util";

const PUBLIC_KEYS = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "NEXT_PUBLIC_SITE_URL"];

// Desktop installers are public artifacts: never package local server credentials.
export function buildDesktopPublicEnv(source) {
  const values = parseEnv(source);
  const key = values.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (key?.startsWith("sb_secret_")) throw new Error("Desktop Supabase key must be public.");
  if (key?.split(".").length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString("utf8"));
      if (payload.role !== "anon") throw new Error("Desktop Supabase key must have the anon role.");
    } catch (error) {
      if (error instanceof Error && error.message.includes("anon role")) throw error;
      throw new Error("Desktop Supabase key is not a valid public JWT.");
    }
  }
  return PUBLIC_KEYS.filter((name) => values[name] !== undefined)
    .map((name) => `${name}=${JSON.stringify(values[name])}`)
    .join("\n") + "\n";
}
