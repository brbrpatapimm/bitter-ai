import "server-only";
import { createHash } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

export interface AuthContext {
  userId: string;
  email: string | null;
  db: SupabaseClient;
  via: "session" | "cli";
}

export function hashCliToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function resolveAuth(request?: Request): Promise<AuthContext | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (user) {
    return {
      userId: user.id,
      email: user.email ?? null,
      db: supabase,
      via: "session",
    };
  }

  const authHeader = request?.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) return null;

  const rawToken = authHeader.slice(7).trim();
  if (!rawToken.startsWith("btr_")) return null;

  const admin = createAdminClient();
  if (!admin) return null;

  const tokenHash = hashCliToken(rawToken);
  const { data: tokenRow, error } = await admin
    .from("cli_tokens")
    .select("id, user_id")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (error || !tokenRow) return null;

  await admin
    .from("cli_tokens")
    .update({ last_used_at: new Date().toISOString() })
    .eq("id", tokenRow.id);

  return {
    userId: tokenRow.user_id,
    email: null,
    db: admin,
    via: "cli",
  };
}
