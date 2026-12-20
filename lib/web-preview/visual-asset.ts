import fs from "node:fs";
import path from "node:path";
import { resolveLocalPath } from "@/lib/local-fs";
import { listCloudProviderConfigs } from "@/lib/cloud-providers";
import { getProviderEnvMap } from "@/lib/providers-hub";
import type { GenerateVisualAssetResult } from "./types";

interface VisualAssetOptions {
  prompt: string;
  cwd: string;
  savePath?: string;
  aspectRatio?: "16:9" | "4:3" | "1:1" | "3:4" | "9:16";
  style?: "editorial" | "monochrome" | "minimal" | "photorealistic" | "illustration";
  embedDataUrl?: boolean;
}

function resolveConfiguredProviderKey(providerId: "gemini" | "openai" | "openrouter"): string {
  try {
    const match = listCloudProviderConfigs().find((c) => c.id === providerId && c.apiKey?.trim());
    if (match?.apiKey?.trim()) return match.apiKey.trim();
  } catch {
    // ignore store read issues
  }
  try {
    const envMap = getProviderEnvMap(providerId);
    for (const keyName of Object.keys(envMap)) {
      if (/api_?key/i.test(keyName) && envMap[keyName]?.trim()) return envMap[keyName].trim();
    }
  } catch {
    // ignore hub read issues
  }
  if (providerId === "gemini") return (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim();
  if (providerId === "openai") return (process.env.OPENAI_API_KEY || "").trim();
  return (process.env.OPENROUTER_API_KEY || "").trim();
}

function buildPhotoSearchKeywords(prompt: string, style?: string): string {
  const stop = new Set([
    "a", "an", "the", "of", "in", "on", "at", "for", "with", "and", "or", "to", "from",
    "high", "resolution", "ultra", "detailed", "cinematic", "photorealistic", "editorial",
    "image", "photo", "picture", "website", "landing", "page", "hero", "background", "design",
    "gambar", "foto", "untuk", "tema", "yang", "dan", "dengan", "tanpa", "teks", "text",
  ]);
  const tokens = prompt
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !stop.has(w));
  const picked = Array.from(new Set(tokens)).slice(0, 4);
  if (style === "monochrome" && !picked.includes("monochrome") && !picked.includes("black")) {
    picked.push("monochrome");
  }
  return picked.join(" ") || "minimalist architecture monochrome";
}

function writeAssetFile(
  buf: Buffer,
  mimeType: string,
  rawSavePath: string | undefined,
  cwd: string,
  embedDataUrl: boolean
): { savedPath: string; relativePath: string; dataUrl?: string } {
  const ext = mimeType.includes("png") ? ".png" : mimeType.includes("webp") ? ".webp" : ".jpg";
  let targetPath: string;
  if (rawSavePath && rawSavePath.trim()) {
    targetPath = resolveLocalPath(rawSavePath.trim(), cwd);
    if (!path.extname(targetPath)) targetPath += ext;
  } else {
    const outDir = path.join(cwd, "assets");
    fs.mkdirSync(outDir, { recursive: true });
    targetPath = path.join(outDir, `visual_${Date.now()}${ext}`);
  }
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, buf);
  const relativePath = path.relative(cwd, targetPath).replace(/\\/g, "/");
  const dataUrl =
    embedDataUrl && buf.length <= 450_000 ? `data:${mimeType};base64,${buf.toString("base64")}` : undefined;
  return { savedPath: targetPath, relativePath, dataUrl };
}

async function tryGenerateWithGemini(
  fullPrompt: string,
  options: VisualAssetOptions,
  embedDataUrl: boolean
): Promise<GenerateVisualAssetResult | null> {
  const geminiKey = resolveConfiguredProviderKey("gemini");
  if (!geminiKey) return null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 25_000);
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent?key=${encodeURIComponent(geminiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: ctrl.signal,
        body: JSON.stringify({
          contents: [{ parts: [{ text: fullPrompt }] }],
          generationConfig: { responseModalities: ["IMAGE"] },
        }),
      }
    );
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }> } }>;
    };
    const part = data.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
    if (!part?.inlineData?.data) return null;
    const mime = part.inlineData.mimeType || "image/png";
    const buf = Buffer.from(part.inlineData.data, "base64");
    const saved = writeAssetFile(buf, mime, options.savePath, options.cwd, embedDataUrl);
    return { ok: true, ...saved, mimeType: mime, bytes: buf.length, provider: "gemini-image" };
  } catch {
    return null;
  }
}

async function tryGenerateWithOpenAI(
  fullPrompt: string,
  options: VisualAssetOptions,
  embedDataUrl: boolean
): Promise<GenerateVisualAssetResult | null> {
  const openaiKey = resolveConfiguredProviderKey("openai");
  if (!openaiKey) return null;
  try {
    const size =
      options.aspectRatio === "1:1"
        ? "1024x1024"
        : options.aspectRatio === "9:16" || options.aspectRatio === "3:4"
          ? "1024x1536"
          : "1536x1024";
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30_000);
    const res = await fetch("https://api.openai.com/v1/images/generations", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${openaiKey}` },
      signal: ctrl.signal,
      body: JSON.stringify({ model: "gpt-image-1", prompt: fullPrompt, size, n: 1 }),
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
    const item = data.data?.[0];
    if (!item?.b64_json) return null;
    const buf = Buffer.from(item.b64_json, "base64");
    const saved = writeAssetFile(buf, "image/png", options.savePath, options.cwd, embedDataUrl);
    return { ok: true, ...saved, mimeType: "image/png", bytes: buf.length, provider: "openai-image" };
  } catch {
    return null;
  }
}

async function tryGenerateWithOpenRouter(
  fullPrompt: string,
  options: VisualAssetOptions,
  embedDataUrl: boolean
): Promise<GenerateVisualAssetResult | null> {
  const openrouterKey = resolveConfiguredProviderKey("openrouter");
  if (!openrouterKey) return null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30_000);
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${openrouterKey}` },
      signal: ctrl.signal,
      body: JSON.stringify({
        model: "google/gemini-2.5-flash-image-preview",
        modalities: ["image", "text"],
        messages: [{ role: "user", content: fullPrompt }],
      }),
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as {
      choices?: Array<{ message?: { images?: Array<{ image_url?: { url?: string } }> } }>;
    };
    const imgUrl = data.choices?.[0]?.message?.images?.[0]?.image_url?.url || "";
    const m = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(imgUrl);
    if (!m) return null;
    const buf = Buffer.from(m[2], "base64");
    const saved = writeAssetFile(buf, m[1], options.savePath, options.cwd, embedDataUrl);
    return { ok: true, ...saved, mimeType: m[1], bytes: buf.length, provider: "openrouter-image" };
  } catch {
    return null;
  }
}

const WIKIMEDIA_JUNK_TERMS = [
  "map", "diagram", "flag", "logo", "icon", "coat_of_arms", "coat of arms",
  "chart", "stamp", "bird", "wing", "feather", "tower", "cathedral",
  "packaging", "cartoon", "drawing", "sketch", "blueprint", "patent",
];

async function tryFetchFromWikimedia(
  prompt: string,
  options: VisualAssetOptions,
  embedDataUrl: boolean
): Promise<GenerateVisualAssetResult | null> {
  const queries = [buildPhotoSearchKeywords(prompt, options.style), buildPhotoSearchKeywords(prompt, undefined)];
  const wantPortrait = options.aspectRatio === "3:4" || options.aspectRatio === "9:16";
  const promptLower = prompt.toLowerCase();
  const junkTerms = WIKIMEDIA_JUNK_TERMS.filter((term) => !promptLower.includes(term.replace(/_/g, " ")));
  const isJunkTitle = (title: string) => junkTerms.some((term) => title.toLowerCase().includes(term));

  for (const q of queries) {
    const apiUrl =
      `https://commons.wikimedia.org/w/api.php?action=query&generator=search` +
      `&gsrsearch=${encodeURIComponent(q)}&gsrnamespace=6&gsrlimit=8` +
      `&prop=imageinfo&iiprop=url|mime|size&iiurlwidth=1280&format=json&origin=*`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10_000);
    const res = await fetch(apiUrl, {
      headers: { "User-Agent": "BitterAI/0.1 (local desktop coding assistant)" },
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (!res.ok) continue;

    const json = (await res.json()) as {
      query?: {
        pages?: Record<
          string,
          { title?: string; imageinfo?: Array<{ url?: string; thumburl?: string; mime?: string; width?: number; height?: number }> }
        >;
      };
    };
    const candidates = Object.values(json.query?.pages ?? [])
      .map((p) => {
        const info = p.imageinfo?.[0];
        return {
          title: p.title || "",
          url: info?.thumburl || info?.url || "",
          mime: info?.mime || "",
          width: info?.width || 0,
          height: info?.height || 0,
        };
      })
      .filter(
        (c) =>
          c.url &&
          !isJunkTitle(c.title) &&
          (c.mime === "image/jpeg" || c.mime === "image/png" || c.mime === "image/webp") &&
          c.width >= 600 &&
          c.height >= 400
      )
      .sort((a, b) => {
        const aMatch = wantPortrait ? (a.height >= a.width ? 1 : 0) : a.width >= a.height ? 1 : 0;
        const bMatch = wantPortrait ? (b.height >= b.width ? 1 : 0) : b.width >= b.height ? 1 : 0;
        return aMatch !== bMatch ? bMatch - aMatch : b.width * b.height - a.width * a.height;
      });

    for (const best of candidates.slice(0, 3)) {
      try {
        const dlCtrl = new AbortController();
        const dlTimer = setTimeout(() => dlCtrl.abort(), 10_000);
        const imgRes = await fetch(best.url, {
          headers: { "User-Agent": "BitterAI/0.1 (local desktop coding assistant)" },
          signal: dlCtrl.signal,
        });
        clearTimeout(dlTimer);
        if (!imgRes.ok) continue;
        const buf = Buffer.from(await imgRes.arrayBuffer());
        if (buf.length < 4096) continue;
        const mime = imgRes.headers.get("content-type")?.split(";")[0]?.trim() || best.mime || "image/jpeg";
        const saved = writeAssetFile(buf, mime, options.savePath, options.cwd, embedDataUrl);
        return {
          ok: true,
          ...saved,
          mimeType: mime,
          bytes: buf.length,
          provider: "wikimedia-commons-photo",
          attribution: `Wikimedia Commons (${best.title.replace(/^File:/i, "")})`,
        };
      } catch {
        // Try next candidate
      }
    }
  }
  return null;
}

export async function generateVisualAsset(options: VisualAssetOptions): Promise<GenerateVisualAssetResult> {
  const prompt = (options.prompt || "").trim();
  if (!prompt) return { ok: false, error: "Image prompt is required." };

  const stylePrefix = options.style ? `${options.style} aesthetic, ` : "";
  const fullPrompt = `${stylePrefix}${prompt}. No text overlay, no watermark, crisp composition.`;
  const embedDataUrl = Boolean(options.embedDataUrl);

  const gemini = await tryGenerateWithGemini(fullPrompt, options, embedDataUrl);
  if (gemini) return gemini;
  const openai = await tryGenerateWithOpenAI(fullPrompt, options, embedDataUrl);
  if (openai) return openai;
  const openrouter = await tryGenerateWithOpenRouter(fullPrompt, options, embedDataUrl);
  if (openrouter) return openrouter;

  try {
    const wiki = await tryFetchFromWikimedia(prompt, options, embedDataUrl);
    if (wiki) return wiki;
    return {
      ok: false,
      error:
        "Could not generate or fetch a matching visual asset. Configure a Gemini/OpenAI/OpenRouter API key in Providers Hub for custom AI image generation, or retry with simpler English visual keywords.",
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Failed to generate visual asset" };
  }
}
