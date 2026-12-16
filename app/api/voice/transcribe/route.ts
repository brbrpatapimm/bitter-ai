import { NextResponse } from "next/server";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolveAuth } from "@/lib/auth";
import { getBitterDataDir } from "@/lib/mcp-store";
import { listCloudProviderConfigs } from "@/lib/cloud-providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const execFileAsync = promisify(execFile);

function normalizeLangCode(raw?: string | null): string | undefined {
  const clean = (raw || "").trim().toLowerCase();
  if (!clean || clean === "auto") return undefined;
  return clean.split(/[-_]/)[0] || undefined;
}

async function tryLocalWhisperCli(
  audioBuffer: Buffer,
  ext: string,
  lang?: string
): Promise<{ text: string; engine: string } | null> {
  const modelsDir = path.join(getBitterDataDir(), "models");
  if (!fs.existsSync(modelsDir)) return null;

  let modelFile: string | null = null;
  try {
    const entries = fs.readdirSync(modelsDir);
    const bin = entries.find((e) => e.toLowerCase().endsWith(".bin") && e.toLowerCase().includes("whisper"));
    if (bin) modelFile = path.join(modelsDir, bin);
  } catch {
    return null;
  }
  if (!modelFile) return null;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-stt-"));
  const audioPath = path.join(tmpDir, `input.${ext || "wav"}`);
  try {
    fs.writeFileSync(audioPath, audioBuffer);
    const args = ["-m", modelFile, "-f", audioPath, "--no-timestamps"];
    if (lang) args.push("-l", lang);

    for (const binName of ["whisper-cli", "whisper"]) {
      try {
        const { stdout } = await execFileAsync(binName, args, {
          timeout: 25_000,
          windowsHide: true,
        });
        const text = (stdout || "").trim();
        if (text) return { text, engine: "local-whisper-cli" };
      } catch {
        // Try next binary
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  return null;
}

async function tryGroqTranscription(
  apiKey: string,
  baseUrl: string,
  audioBuffer: Buffer,
  fileName: string,
  mimeType: string,
  lang?: string
): Promise<{ text: string; engine: string } | null> {
  const fd = new FormData();
  const arrayBuf = audioBuffer.buffer.slice(
    audioBuffer.byteOffset,
    audioBuffer.byteOffset + audioBuffer.byteLength
  ) as ArrayBuffer;
  fd.append("file", new Blob([arrayBuf], { type: mimeType }), fileName);
  fd.append("model", "whisper-large-v3-turbo");
  if (lang) fd.append("language", lang);

  const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/audio/transcriptions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
    body: fd,
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { text?: string };
  const text = (data.text || "").trim();
  return text ? { text, engine: "groq-whisper-v3-turbo" } : null;
}

async function tryGeminiTranscription(
  apiKey: string,
  audioBuffer: Buffer,
  mimeType: string,
  lang?: string
): Promise<{ text: string; engine: string } | null> {
  const langHint = lang
    ? `The speaker language hint is "${lang}", though handle mixed/code-switched speech accurately.`
    : "Auto-detect the spoken language (Indonesian, English, Japanese, Chinese, Korean, Arabic, or any other language).";
  const cleanKey = apiKey.trim();
  const isApiKey = /^AIza/i.test(cleanKey);
  const endpoint = isApiKey
    ? `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(cleanKey)}`
    : "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (!isApiKey) {
    headers.Authorization = `Bearer ${cleanKey}`;
  }

  const res = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({
      contents: [
        {
          parts: [
            {
              text: `Transcribe the spoken audio accurately verbatim. ${langHint} Return ONLY the plain transcript text with proper punctuation and zero commentary.`,
            },
            {
              inline_data: {
                mime_type: mimeType || "audio/wav",
                data: audioBuffer.toString("base64"),
              },
            },
          ],
        },
      ],
      generationConfig: { temperature: 0 },
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = (data.candidates?.[0]?.content?.parts?.[0]?.text || "").trim();
  return text ? { text, engine: "gemini-2.5-flash" } : null;
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json({ ok: false, error: "Expected multipart form data." }, { status: 400 });
  }

  const file = formData.get("audio");
  if (!(file instanceof Blob) || file.size === 0) {
    return NextResponse.json({ ok: false, error: "Audio file is required." }, { status: 400 });
  }
  if (file.size > 24 * 1024 * 1024) {
    return NextResponse.json({ ok: false, error: "Audio exceeds 24 MB limit." }, { status: 400 });
  }

  const rawLang = formData.get("language");
  const lang = normalizeLangCode(typeof rawLang === "string" ? rawLang : undefined);
  const audioBuffer = Buffer.from(await file.arrayBuffer());
  const mimeType = file.type || "audio/wav";
  const fileName = "name" in file && typeof file.name === "string" && file.name ? file.name : "voice.wav";
  const ext = path.extname(fileName).replace(".", "") || (mimeType.includes("webm") ? "webm" : "wav");

  // 1. Try local Whisper CLI first (if user installed whisper-cli + .bin in ~/.bitter-ai/models)
  const localRes = await tryLocalWhisperCli(audioBuffer, ext, lang).catch(() => null);
  if (localRes) {
    return NextResponse.json({ ok: true, text: localRes.text, engine: localRes.engine });
  }

  // 2. Try configured fast Cloud STT gateways (Groq Whisper -> Gemini Audio)
  const providers = listCloudProviderConfigs();
  const groq = providers.find((p) => p.id === "groq" && p.enabled && p.apiKey);
  if (groq) {
    const groqRes = await tryGroqTranscription(
      groq.apiKey,
      groq.baseUrl,
      audioBuffer,
      fileName,
      mimeType,
      lang
    ).catch(() => null);
    if (groqRes) {
      return NextResponse.json({ ok: true, text: groqRes.text, engine: groqRes.engine });
    }
  }

  const gemini = providers.find((p) => p.id === "gemini" && p.enabled && p.apiKey);
  if (gemini) {
    const gemRes = await tryGeminiTranscription(gemini.apiKey, audioBuffer, mimeType, lang).catch(
      () => null
    );
    if (gemRes) {
      return NextResponse.json({ ok: true, text: gemRes.text, engine: gemRes.engine });
    }
  }

  return NextResponse.json({
    ok: false,
    error:
      "No local whisper-cli or Groq/Gemini voice key is configured. Click 'Load Local Whisper' in the Voice bar for 100% offline multilingual transcription.",
  });
}
