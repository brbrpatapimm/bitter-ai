import { describe, expect, it } from "vitest";
import { buildDesktopPublicEnv } from "../../../scripts/desktop-public-env.mjs";

describe("desktop public environment", () => {
  it("only includes explicitly public settings in the installer", () => {
    const result = buildDesktopPublicEnv([
      "NEXT_PUBLIC_SUPABASE_URL=https://example.supabase.co",
      "NEXT_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_example",
      "SUPABASE_SERVICE_ROLE_KEY=private",
      "FREELLMAPI_API_KEY=private",
      "NEXT_PUBLIC_UNRELATED=private",
    ].join("\n"));
    expect(result).toContain("NEXT_PUBLIC_SUPABASE_URL=");
    expect(result).toContain("NEXT_PUBLIC_SUPABASE_ANON_KEY=");
    expect(result).not.toContain("private");
  });

  it("rejects privileged Supabase keys in the public key field", () => {
    const payload = Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url");
    expect(() => buildDesktopPublicEnv(`NEXT_PUBLIC_SUPABASE_ANON_KEY=a.${payload}.b`)).toThrow();
    expect(() => buildDesktopPublicEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY=sb_secret_example")).toThrow();
  });
});
