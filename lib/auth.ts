import "server-only";
import { createHash } from "crypto";
import { createClient as createSupabaseClient, type SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { verifySameOriginMutation } from "@/lib/request-security";
import {
  findLocalCliTokenBinding,
  needsLocalCliBindingRefresh,
  readMirroredLocalMcpToken,
  removeLocalCliTokenBinding,
  saveLocalCliTokenBinding,
} from "@/lib/local-cli-auth";

export interface AuthContext {
  userId: string;
  email: string | null;
  db: SupabaseClient;
  via: "session" | "cli";
}

export function hashCliToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

async function syncMirroredTokenIfNeeded(
  supabase: SupabaseClient,
  userId: string,
  email: string | null
): Promise<void> {
  if (!isLocalDesktopRuntime()) return;
  const mirrored = readMirroredLocalMcpToken();
  if (!mirrored || !mirrored.id) return;
  if (!needsLocalCliBindingRefresh(mirrored.token, userId)) return;

  try {
    const [{ data: sess }, { data: ownedRow }] = await Promise.all([
      supabase.auth.getSession(),
      supabase
        .from("cli_tokens")
        .select("id, token_prefix")
        .eq("id", mirrored.id)
        .eq("user_id", userId)
        .maybeSingle(),
    ]);
    const session = sess?.session;
    if (
      ownedRow &&
      session?.access_token &&
      session.refresh_token
    ) {
      saveLocalCliTokenBinding({
        id: ownedRow.id,
        rawToken: mirrored.token,
        tokenPrefix:
          ownedRow.token_prefix ||
          `${mirrored.token.slice(0, 10)}...${mirrored.token.slice(-4)}`,
        userId,
        email,
        session: {
          access_token: session.access_token,
          refresh_token: session.refresh_token,
        },
      });
    }
  } catch {
    // Non-fatal local binding sync
  }
}

const LOCAL_SESSION_CACHE_TTL_MS = 30_000;
const gAuthCache = globalThis as unknown as {
  __bitterLocalSessionAuthCache?: Map<
    string,
    { userId: string; email: string | null; expiresAt: number }
  >;
};
if (!gAuthCache.__bitterLocalSessionAuthCache) {
  gAuthCache.__bitterLocalSessionAuthCache = new Map();
}
const localSessionAuthCache = gAuthCache.__bitterLocalSessionAuthCache;

export async function resolveAuth(request?: Request): Promise<AuthContext | null> {
  const supabase = await createClient();

  // Fast-path for local desktop loopback sessions: verify CSRF first on every request,
  // then reuse a short 30s user-identity cache keyed by the exact session cookie hash
  // so every chat message doesn't pay a 300-500ms remote Supabase auth.getUser() HTTPS round-trip.
  const rawCookie = request?.headers.get("cookie") ?? "";
  const cookieKey =
    isLocalDesktopRuntime() && rawCookie.length > 0
      ? createHash("sha256").update(rawCookie).digest("hex")
      : null;

  if (cookieKey) {
    const cached = localSessionAuthCache.get(cookieKey);
    if (cached && cached.expiresAt > Date.now()) {
      if (request) {
        const csrf = verifySameOriginMutation(request);
        if (!csrf.ok) {
          return null;
        }
      }
      return {
        userId: cached.userId,
        email: cached.email,
        db: supabase,
        via: "session",
      };
    }
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (user) {
    if (request) {
      const csrf = verifySameOriginMutation(request);
      if (!csrf.ok) {
        return null;
      }
    }
    if (cookieKey) {
      if (localSessionAuthCache.size > 16) localSessionAuthCache.clear();
      localSessionAuthCache.set(cookieKey, {
        userId: user.id,
        email: user.email ?? null,
        expiresAt: Date.now() + LOCAL_SESSION_CACHE_TTL_MS,
      });
    }
    void syncMirroredTokenIfNeeded(supabase, user.id, user.email ?? null);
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
  if (admin) {
    const tokenHash = hashCliToken(rawToken);
    const { data: tokenRow, error } = await admin
      .from("cli_tokens")
      .select("id, user_id")
      .eq("token_hash", tokenHash)
      .maybeSingle();

    if (!error && tokenRow) {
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
  }

  // Standalone Windows desktop installs intentionally omit SUPABASE_SERVICE_ROLE_KEY.
  // Resolve local CLI/MCP tokens via DPAPI-encrypted user session + live RLS verification.
  if (isLocalDesktopRuntime()) {
    const matched = findLocalCliTokenBinding(rawToken);
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (matched && url && anonKey) {
      return await resolveLocalDesktopCliAuthSingleFlight(matched.binding.tokenHash, rawToken, url, anonKey);
    }
  }

  return null;
}

const localCliAuthInFlight = new Map<string, Promise<AuthContext | null>>();

function resolveLocalDesktopCliAuthSingleFlight(
  tokenHash: string,
  rawToken: string,
  url: string,
  anonKey: string
): Promise<AuthContext | null> {
  const existing = localCliAuthInFlight.get(tokenHash);
  if (existing) return existing;

  const task = (async (): Promise<AuthContext | null> => {
    const matched = findLocalCliTokenBinding(rawToken);
    if (!matched) return null;

    const cliClient = createSupabaseClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: sessData, error: sessErr } = await cliClient.auth.setSession({
      access_token: matched.session.access_token,
      refresh_token: matched.session.refresh_token,
    });

    const resolvedUser = sessData?.user;
    if (sessErr || resolvedUser?.id !== matched.binding.userId) {
      return null;
    }

    const { data: ownedTokenRow, error: ownedTokenErr } = await cliClient
      .from("cli_tokens")
      .select("id")
      .eq("id", matched.binding.id)
      .eq("user_id", resolvedUser.id)
      .maybeSingle();

    // Only delete local binding when DB confirms the token row was revoked (never on transient DB/network errors)
    if (ownedTokenErr) {
      return null;
    }
    if (!ownedTokenRow) {
      removeLocalCliTokenBinding(matched.binding.id);
      return null;
    }

    if (sessData.session?.access_token && sessData.session?.refresh_token) {
      saveLocalCliTokenBinding({
        id: matched.binding.id,
        tokenHash: matched.binding.tokenHash,
        tokenPrefix: matched.binding.tokenPrefix,
        userId: resolvedUser.id,
        email: resolvedUser.email ?? matched.binding.email,
        session: {
          access_token: sessData.session.access_token,
          refresh_token: sessData.session.refresh_token,
        },
      });
    }

    await cliClient
      .from("cli_tokens")
      .update({ last_used_at: new Date().toISOString() })
      .eq("id", matched.binding.id);

    return {
      userId: resolvedUser.id,
      email: resolvedUser.email ?? matched.binding.email ?? null,
      db: cliClient,
      via: "cli",
    };
  })().finally(() => {
    if (localCliAuthInFlight.get(tokenHash) === task) {
      localCliAuthInFlight.delete(tokenHash);
    }
  });

  localCliAuthInFlight.set(tokenHash, task);
  return task;
}
