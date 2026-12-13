import { NextResponse } from "next/server";
import { randomBytes } from "crypto";
import fs from "fs";
import path from "path";
import { z } from "zod";
import { hashCliToken, resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { getBitterDataDir } from "@/lib/mcp-store";
import {
  removeLocalCliTokenBinding,
  saveLocalCliTokenBinding,
} from "@/lib/local-cli-auth";

const createTokenSchema = z.object({
  name: z.string().trim().min(1).max(60).default("CLI"),
});

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data, error } = await auth.db
    .from("cli_tokens")
    .select("id, name, token_prefix, last_used_at, created_at")
    .eq("user_id", auth.userId)
    .order("created_at", { ascending: false });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ tokens: data ?? [] });
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => ({}));
  const parsed = createTokenSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid token name" }, { status: 400 });
  }

  const rawToken = `btr_${randomBytes(24).toString("hex")}`;
  const tokenHash = hashCliToken(rawToken);
  const tokenPrefix = `${rawToken.slice(0, 10)}...${rawToken.slice(-4)}`;

  const { data, error } = await auth.db
    .from("cli_tokens")
    .insert({
      user_id: auth.userId,
      name: parsed.data.name,
      token_hash: tokenHash,
      token_prefix: tokenPrefix,
    })
    .select("id, name, token_prefix, last_used_at, created_at")
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  // Mirror newly minted CLI token locally ONLY on local desktop installs (with 0o600 permissions)
  if (isLocalDesktopRuntime()) {
    try {
      const tokenFile = path.join(getBitterDataDir(), "local-mcp-token.json");
      fs.writeFileSync(
        tokenFile,
        JSON.stringify({ token: rawToken, id: data?.id, updatedAt: new Date().toISOString() }, null, 2),
        { encoding: "utf8", mode: 0o600 }
      );
      const { data: sessData } = await auth.db.auth.getSession();
      const sess = sessData?.session;
      if (data?.id && sess?.access_token && sess.refresh_token) {
        saveLocalCliTokenBinding({
          id: data.id,
          rawToken,
          tokenPrefix,
          userId: auth.userId,
          email: auth.email,
          session: {
            access_token: sess.access_token,
            refresh_token: sess.refresh_token,
          },
        });
      }
    } catch {
      // Non-fatal local cache
    }
  }

  return NextResponse.json({
    token: data,
    plaintext: rawToken,
  });
}

export async function DELETE(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");
  if (!id) {
    return NextResponse.json({ error: "Missing token id" }, { status: 400 });
  }

  const { data: deletedRows, error } = await auth.db
    .from("cli_tokens")
    .delete()
    .eq("id", id)
    .eq("user_id", auth.userId)
    .select("id");

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  if (isLocalDesktopRuntime() && Array.isArray(deletedRows) && deletedRows.length > 0) {
    removeLocalCliTokenBinding(id);
  }
  return NextResponse.json({ ok: true });
}
