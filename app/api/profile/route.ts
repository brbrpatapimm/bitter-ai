import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";

const updateProfileSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  default_model: z.string().trim().min(1).max(120).optional(),
  theme: z.enum(["system", "light", "dark"]).optional(),
});

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data, error } = await auth.db
    .from("profiles")
    .select("id, name, avatar_url, default_model, theme, created_at, updated_at")
    .eq("id", auth.userId)
    .maybeSingle();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    profile: data ?? {
      id: auth.userId,
      name: auth.email?.split("@")[0] ?? "User",
      avatar_url: null,
      default_model: "balanced",
      theme: "dark",
    },
    email: auth.email,
  });
}

export async function PATCH(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = updateProfileSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid profile payload" }, { status: 400 });
  }

  const updates = {
    ...parsed.data,
    updated_at: new Date().toISOString(),
  };

  const { data, error } = await auth.db
    .from("profiles")
    .upsert({ id: auth.userId, ...updates }, { onConflict: "id" })
    .select("id, name, avatar_url, default_model, theme")
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ profile: data });
}
