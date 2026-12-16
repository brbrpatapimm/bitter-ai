import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { fetchLiveModels, getClientForModel } from "@/lib/llm";
import { resolveModelChain } from "@/lib/models";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const completeSchema = z.object({
  path: z.string().max(300),
  language: z.string().max(40).default("plaintext"),
  prefix: z.string().max(6000),
  suffix: z.string().max(2000).default(""),
});

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ completion: "" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = completeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ completion: "" }, { status: 400 });
  }

  const { path: filePath, language, prefix, suffix } = parsed.data;
  if (prefix.trim().length < 3) {
    return NextResponse.json({ completion: "" });
  }

  try {
    const live = await fetchLiveModels();
    const candidates = resolveModelChain("fast", live.models).slice(0, 3);

    for (const model of candidates) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4500);
      try {
        const { client, upstreamModel } = getClientForModel(model);
        const resp = await client.chat.completions.create(
          {
            model: upstreamModel,
            max_tokens: 96,
            temperature: 0.15,
            messages: [
              {
                role: "system",
                content:
                  "You are an inline code autocomplete engine (like Cursor Tab). Output ONLY the exact code continuation to insert at <CURSOR>. Do NOT wrap in markdown code fences, do NOT explain, do NOT repeat text already before <CURSOR>. Keep it concise (1-4 lines max).",
              },
              {
                role: "user",
                content: `File: ${filePath} (${language})\n\n${prefix.slice(-2400)}<CURSOR>${suffix.slice(0, 600)}`,
              },
            ],
          },
          { signal: controller.signal }
        );

        let text = resp.choices?.[0]?.message?.content ?? "";
        // Strip accidental code fences
        text = text.replace(/^```[a-zA-Z0-9_-]*\r?\n?/, "").replace(/\r?\n?```$/, "");
        if (text.trim()) {
          return NextResponse.json({ completion: text, model });
        }
      } catch {
        // Try next fast candidate
      } finally {
        clearTimeout(timer);
      }
    }
  } catch {
    // Silent fallback for inline autocomplete
  }

  return NextResponse.json({ completion: "" });
}
