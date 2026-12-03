import { NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { z } from "zod";
import { hashCliToken, resolveAuth } from "@/lib/auth";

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

  const { error } = await auth.db
    .from("cli_tokens")
    .delete()
    .eq("id", id)
    .eq("user_id", auth.userId);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
