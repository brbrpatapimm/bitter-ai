import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { resolveLocalPath } from "@/lib/local-fs";
import { listCloudProviderConfigs } from "@/lib/cloud-providers";
import { getProviderEnvMap } from "@/lib/providers-hub";

export interface PreviewViewportSpec {
  name: string;
  width: number;
  height: number;
  mobile: boolean;
}

export interface OverflowingElementInfo {
  selector: string;
  rightPx: number;
  overflowPx: number;
  widthPx: number;
}

export interface ViewportAuditResult {
  name: string;
  width: number;
  height: number;
  mobile: boolean;
  screenshotPath: string;
  dataUrl: string;
  bytes: number;
  title: string;
  scrollWidth: number;
  clientWidth: number;
  scrollHeight: number;
  horizontalOverflowPx: number;
  overflowingElements: OverflowingElementInfo[];
  imgCount: number;
  brokenImgCount: number;
  svgCount: number;
  fontsLoaded: string[];
  h1Text: string;
}

export interface PreviewWebPageResult {
  ok: boolean;
  targetUrl: string;
  browserUsed?: string;
  elapsedMs: number;
  consoleErrors: string[];
  pageErrors: string[];
  viewports: ViewportAuditResult[];
  summary: string;
  error?: string;
}

const DEFAULT_VIEWPORTS: PreviewViewportSpec[] = [
  { name: "desktop", width: 1440, height: 900, mobile: false },
  { name: "mobile", width: 390, height: 844, mobile: true },
];

export function findInstalledChromiumBinary(): string | null {
  const localAppData = process.env.LOCALAPPDATA || "";
  const programFiles = process.env.ProgramFiles || "C:\\Program Files";
  const programFilesX86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";

  const candidates = [
    path.join(programFiles, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
    path.join(localAppData, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
    path.join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
    path.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
    path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe"),
  ];

  for (const cand of candidates) {
    if (cand && fs.existsSync(cand)) {
      return cand;
    }
  }
  return null;
}

export function normalizePreviewTargetUrl(
  rawTarget: string,
  cwd: string
): { ok: true; url: string; resolvedPath?: string } | { ok: false; error: string } {
  const trimmed = (rawTarget || "").trim();
  if (!trimmed) {
    return { ok: false, error: "Preview target (local HTML file path or localhost/URL) is required." };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return { ok: false, error: "Only http:// and https:// URLs are supported." };
      }
      return { ok: true, url: parsed.toString() };
    } catch {
      return { ok: false, error: `Invalid URL: ${trimmed}` };
    }
  }

  if (/^file:\/\//i.test(trimmed)) {
    return { ok: true, url: trimmed };
  }

  const resolved = resolveLocalPath(trimmed, cwd);
  if (!fs.existsSync(resolved)) {
    return { ok: false, error: `Local file not found: ${resolved}` };
  }
  return {
    ok: true,
    url: pathToFileURL(resolved).toString(),
    resolvedPath: resolved,
  };
}

function getPreviewOutputDir(): string {
  const dir = path.join(os.homedir(), ".bitter-ai", "previews");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message?: string };
}

class EphemeralCdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (val: Record<string, unknown>) => void; reject: (err: Error) => void }
  >();
  public consoleErrors: string[] = [];
  public pageErrors: string[] = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    this.ws.addEventListener("message", (ev) => {
      try {
        const raw = typeof ev.data === "string" ? ev.data : Buffer.from(ev.data as ArrayBuffer).toString("utf8");
        const msg = JSON.parse(raw) as CdpMessage;
        if (typeof msg.id === "number") {
          const waiter = this.pending.get(msg.id);
          if (waiter) {
            this.pending.delete(msg.id);
            if (msg.error) {
              waiter.reject(new Error(msg.error.message || "CDP command error"));
            } else {
              waiter.resolve(msg.result ?? {});
            }
          }
          return;
        }
        if (msg.method === "Runtime.consoleAPICalled" && msg.params) {
          const type = String(msg.params.type ?? "");
          if (type === "error") {
            const args = Array.isArray(msg.params.args) ? msg.params.args : [];
            const text = args
              .map((a) => {
                const rec = a as { value?: unknown; description?: string };
                return typeof rec.value === "string"
                  ? rec.value
                  : rec.description || JSON.stringify(rec.value ?? "");
              })
              .join(" ")
              .trim();
            if (text && this.consoleErrors.length < 15) {
              this.consoleErrors.push(text.slice(0, 260));
            }
          }
        } else if (msg.method === "Runtime.exceptionThrown" && msg.params) {
          const details = (msg.params.exceptionDetails ?? {}) as {
            text?: string;
            exception?: { description?: string };
          };
          const desc = (details.exception?.description || details.text || "Uncaught exception").trim();
          if (desc && this.pageErrors.length < 15) {
            this.pageErrors.push(desc.slice(0, 260));
          }
        }
      } catch {
        // Ignore malformed CDP event frame
      }
    });
  }

  static async connect(wsUrl: string, timeoutMs = 8000): Promise<EphemeralCdpClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP WebSocket connect timeout")), timeoutMs);
      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("CDP WebSocket connection failed"));
      });
    });
    return new EphemeralCdpClient(ws);
  }

  send(method: string, params: Record<string, unknown> = {}, timeoutMs = 10000): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout on ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // ignore close errors
    }
  }
}

const DOM_AUDIT_EXPRESSION = `(() => {
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const sw = document.documentElement.scrollWidth;
  const sh = document.documentElement.scrollHeight;
  const overflowing = [];
  const seen = new Set();
  const nodes = document.querySelectorAll('body *');
  for (let i = 0; i < nodes.length && overflowing.length < 6; i++) {
    const el = nodes[i];
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (rect.right > vw + 2) {
      const tag = el.tagName.toLowerCase();
      const idPart = el.id ? '#' + el.id : '';
      const clsPart = typeof el.className === 'string' && el.className.trim()
        ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.')
        : '';
      const sel = tag + idPart + clsPart;
      if (!seen.has(sel)) {
        seen.add(sel);
        overflowing.push({
          selector: sel,
          rightPx: Math.round(rect.right),
          overflowPx: Math.round(rect.right - vw),
          widthPx: Math.round(rect.width)
        });
      }
    }
  }
  const imgs = Array.from(document.images || []);
  const brokenImgs = imgs.filter(img => !img.complete || img.naturalWidth === 0).length;
  const fonts = [];
  if (document.fonts) {
    document.fonts.forEach(f => {
      if (f.status === 'loaded' && !fonts.includes(f.family)) {
        fonts.push(f.family.replace(/^["']|["']$/g, ''));
      }
    });
  }
  const h1 = document.querySelector('h1');
  return JSON.stringify({
    title: document.title || '',
    scrollWidth: sw,
    clientWidth: vw,
    scrollHeight: sh,
    horizontalOverflowPx: Math.max(0, sw - vw),
    overflowingElements: overflowing,
    imgCount: imgs.length,
    brokenImgCount: brokenImgs,
    svgCount: document.querySelectorAll('svg').length,
    fontsLoaded: fonts.slice(0, 8),
    h1Text: h1 ? (h1.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 120) : ''
  });
})()`;

/**
 * Renders a local HTML file or live URL in an ephemeral headless Chromium browser
 * with an isolated `--user-data-dir`, captures desktop + mobile screenshots, and returns
 * exact horizontal-overflow, broken-image, loaded-font, and console/page-error diagnostics.
 */
export async function previewWebPage(options: {
  target: string;
  cwd: string;
  viewports?: PreviewViewportSpec[];
  fullPage?: boolean;
  waitMs?: number;
}): Promise<PreviewWebPageResult> {
  const t0 = Date.now();
  const normalized = normalizePreviewTargetUrl(options.target, options.cwd);
  if (!normalized.ok) {
    return {
      ok: false,
      targetUrl: options.target,
      elapsedMs: Date.now() - t0,
      consoleErrors: [],
      pageErrors: [],
      viewports: [],
      summary: normalized.error,
      error: normalized.error,
    };
  }

  const exe = findInstalledChromiumBinary();
  if (!exe) {
    const err = "No Chromium browser (Brave, Microsoft Edge, or Google Chrome) found on this machine.";
    return {
      ok: false,
      targetUrl: normalized.url,
      elapsedMs: Date.now() - t0,
      consoleErrors: [],
      pageErrors: [],
      viewports: [],
      summary: err,
      error: err,
    };
  }

  const viewports =
    options.viewports && options.viewports.length > 0
      ? options.viewports.slice(0, 3)
      : DEFAULT_VIEWPORTS;
  const fullPage = Boolean(options.fullPage);
  const waitMs = Math.max(250, Math.min(4000, Number(options.waitMs) || 850));

  const port = 19300 + Math.floor(Math.random() * 600);
  const profileDir = path.join(
    os.tmpdir(),
    `bitter_preview_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
  );
  fs.mkdirSync(profileDir, { recursive: true });

  const child = spawn(
    exe,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--mute-audio",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      "about:blank",
    ],
    { stdio: "ignore", windowsHide: true }
  );

  let cdp: EphemeralCdpClient | null = null;
  try {
    let wsUrl = "";
    for (let attempt = 0; attempt < 45; attempt++) {
      await new Promise((r) => setTimeout(r, 150));
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`);
        if (res.ok) {
          const list = (await res.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
          const page = list.find((item) => item.type === "page" && item.webSocketDebuggerUrl);
          if (page?.webSocketDebuggerUrl) {
            wsUrl = page.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {
        // Browser still warming up
      }
    }

    if (!wsUrl) {
      throw new Error("Headless browser failed to expose CDP debugger port within timeout.");
    }

    cdp = await EphemeralCdpClient.connect(wsUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");

    const outDir = getPreviewOutputDir();
    const stamp = Date.now();
    const results: ViewportAuditResult[] = [];

    for (const vp of viewports) {
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: vp.mobile ? 2 : 1,
        mobile: vp.mobile,
      });

      await cdp.send("Page.navigate", { url: normalized.url });
      // Wait for fonts & layout settle
      await new Promise((r) => setTimeout(r, waitMs));
      try {
        await cdp.send("Runtime.evaluate", {
          expression: "document.fonts ? document.fonts.ready.then(() => true) : true",
          awaitPromise: true,
          returnByValue: true,
        }, 2500);
      } catch {
        // Proceed if font wait times out offline
      }

      // Trigger all `loading="lazy"` images via eager flip + scroll sweep so below-the-fold photos render cleanly
      try {
        await cdp.send(
          "Runtime.evaluate",
          {
            expression: `(async () => {
              const imgs = Array.from(document.images || []);
              for (const img of imgs) {
                if (img.loading === 'lazy') img.loading = 'eager';
              }
              const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
              if (maxY > 0) {
                window.scrollTo(0, Math.floor(maxY * 0.45));
                await new Promise(r => setTimeout(r, 120));
                window.scrollTo(0, maxY);
                await new Promise(r => setTimeout(r, 180));
                window.scrollTo(0, 0);
              }
              await Promise.race([
                Promise.all(imgs.map(img => img.complete ? Promise.resolve() : new Promise(res => {
                  img.addEventListener('load', res, { once: true });
                  img.addEventListener('error', res, { once: true });
                }))),
                new Promise(r => setTimeout(r, 1800))
              ]);
              return true;
            })()`,
            awaitPromise: true,
            returnByValue: true,
          },
          3000
        );
      } catch {
        // Proceed even if lazy-image sweep times out
      }

      const evalRes = await cdp.send("Runtime.evaluate", {
        expression: DOM_AUDIT_EXPRESSION,
        returnByValue: true,
      });

      let parsedAudit: Partial<ViewportAuditResult> = {};
      const rawVal = (evalRes.result as { value?: unknown } | undefined)?.value;
      if (typeof rawVal === "string") {
        try {
          parsedAudit = JSON.parse(rawVal) as Partial<ViewportAuditResult>;
        } catch {
          // ignore parse failure
        }
      }

      const shotRes = await cdp.send("Page.captureScreenshot", {
        format: "jpeg",
        quality: 88,
        captureBeyondViewport: fullPage,
      });
      const base64Data = typeof shotRes.data === "string" ? shotRes.data : "";
      const safeName = vp.name.replace(/[^a-z0-9_-]/gi, "_").toLowerCase();
      const shotPath = path.join(outDir, `preview_${stamp}_${safeName}.jpg`);
      const buf = Buffer.from(base64Data, "base64");
      fs.writeFileSync(shotPath, buf);

      results.push({
        name: vp.name,
        width: vp.width,
        height: vp.height,
        mobile: vp.mobile,
        screenshotPath: shotPath,
        dataUrl: `data:image/jpeg;base64,${base64Data}`,
        bytes: buf.length,
        title: parsedAudit.title ?? "",
        scrollWidth: parsedAudit.scrollWidth ?? vp.width,
        clientWidth: parsedAudit.clientWidth ?? vp.width,
        scrollHeight: parsedAudit.scrollHeight ?? vp.height,
        horizontalOverflowPx: parsedAudit.horizontalOverflowPx ?? 0,
        overflowingElements: Array.isArray(parsedAudit.overflowingElements)
          ? parsedAudit.overflowingElements
          : [],
        imgCount: parsedAudit.imgCount ?? 0,
        brokenImgCount: parsedAudit.brokenImgCount ?? 0,
        svgCount: parsedAudit.svgCount ?? 0,
        fontsLoaded: Array.isArray(parsedAudit.fontsLoaded) ? parsedAudit.fontsLoaded : [],
        h1Text: parsedAudit.h1Text ?? "",
      });
    }

    const issues: string[] = [];
    for (const r of results) {
      if (r.horizontalOverflowPx > 0) {
        const sels = r.overflowingElements.map((e) => `${e.selector} (+${e.overflowPx}px)`).join(", ");
        issues.push(`${r.name} horizontal overflow +${r.horizontalOverflowPx}px${sels ? ` [${sels}]` : ""}`);
      }
      if (r.brokenImgCount > 0) {
        issues.push(`${r.name} has ${r.brokenImgCount} broken <img> element(s)`);
      }
    }
    if (cdp.consoleErrors.length > 0) {
      issues.push(`${cdp.consoleErrors.length} console error(s)`);
    }
    if (cdp.pageErrors.length > 0) {
      issues.push(`${cdp.pageErrors.length} uncaught page error(s)`);
    }

    const summary =
      issues.length === 0
        ? `Rendered cleanly across ${results.length} viewport(s) with 0 horizontal overflow, 0 broken images, and 0 JS errors.`
        : `Rendered ${results.length} viewport(s). Issues detected: ${issues.join("; ")}.`;

    return {
      ok: true,
      targetUrl: normalized.url,
      browserUsed: path.basename(exe),
      elapsedMs: Date.now() - t0,
      consoleErrors: cdp.consoleErrors,
      pageErrors: cdp.pageErrors,
      viewports: results,
      summary,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to render web preview";
    return {
      ok: false,
      targetUrl: normalized.url,
      browserUsed: path.basename(exe),
      elapsedMs: Date.now() - t0,
      consoleErrors: cdp?.consoleErrors ?? [],
      pageErrors: cdp?.pageErrors ?? [],
      viewports: [],
      summary: msg,
      error: msg,
    };
  } finally {
    cdp?.close();
    try {
      child.kill("SIGKILL");
    } catch {
      // ignore kill error
    }
    await new Promise((r) => setTimeout(r, 150));
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
}

export interface GenerateVisualAssetResult {
  ok: boolean;
  savedPath?: string;
  relativePath?: string;
  mimeType?: string;
  bytes?: number;
  provider?: "gemini-image" | "openai-image" | "openrouter-image" | "wikimedia-commons-photo";
  attribution?: string;
  dataUrl?: string;
  error?: string;
}

function resolveConfiguredProviderKey(providerId: "gemini" | "openai" | "openrouter"): string {
  try {
    const cloudConfigs = listCloudProviderConfigs();
    const match = cloudConfigs.find((c) => c.id === providerId && c.apiKey?.trim());
    if (match?.apiKey?.trim()) return match.apiKey.trim();
  } catch {
    // ignore store read issues
  }
  try {
    const envMap = getProviderEnvMap(providerId);
    for (const keyName of Object.keys(envMap)) {
      if (/api_?key/i.test(keyName) && envMap[keyName]?.trim()) {
        return envMap[keyName].trim();
      }
    }
  } catch {
    // ignore hub read issues
  }
  if (providerId === "gemini") {
    return (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim();
  }
  if (providerId === "openai") {
    return (process.env.OPENAI_API_KEY || "").trim();
  }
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
    if (!path.extname(targetPath)) {
      targetPath += ext;
    }
  } else {
    const outDir = path.join(cwd, "assets");
    fs.mkdirSync(outDir, { recursive: true });
    targetPath = path.join(outDir, `visual_${Date.now()}${ext}`);
  }
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, buf);
  const relativePath = path.relative(cwd, targetPath).replace(/\\/g, "/");
  const dataUrl =
    embedDataUrl && buf.length <= 450_000
      ? `data:${mimeType};base64,${buf.toString("base64")}`
      : undefined;
  return { savedPath: targetPath, relativePath, dataUrl };
}

/**
 * Generates or sources a real high-resolution visual asset for websites/UI:
 * 1. Gemini native image generation (`gemini-2.5-flash-image`) when a Gemini API key is configured.
 * 2. OpenAI Images API (`gpt-image-1`) when an OpenAI API key is configured.
 * 3. OpenRouter multimodal image generation when an OpenRouter API key is configured.
 * 4. Official Wikimedia Commons high-resolution photography API (zero-key fallback, always clearly attributed).
 */
export async function generateVisualAsset(options: {
  prompt: string;
  cwd: string;
  savePath?: string;
  aspectRatio?: "16:9" | "4:3" | "1:1" | "3:4" | "9:16";
  style?: "editorial" | "monochrome" | "minimal" | "photorealistic" | "illustration";
  embedDataUrl?: boolean;
}): Promise<GenerateVisualAssetResult> {
  const prompt = (options.prompt || "").trim();
  if (!prompt) {
    return { ok: false, error: "Image prompt is required." };
  }
  const stylePrefix = options.style ? `${options.style} aesthetic, ` : "";
  const fullPrompt = `${stylePrefix}${prompt}. No text overlay, no watermark, crisp composition.`;
  const embedDataUrl = Boolean(options.embedDataUrl);

  // Tier 1: Gemini Native Image Generation
  const geminiKey = resolveConfiguredProviderKey("gemini");
  if (geminiKey) {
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
      if (res.ok) {
        const data = (await res.json()) as {
          candidates?: Array<{
            content?: { parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }> };
          }>;
        };
        const part = data.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
        if (part?.inlineData?.data) {
          const mime = part.inlineData.mimeType || "image/png";
          const buf = Buffer.from(part.inlineData.data, "base64");
          const saved = writeAssetFile(buf, mime, options.savePath, options.cwd, embedDataUrl);
          return {
            ok: true,
            ...saved,
            mimeType: mime,
            bytes: buf.length,
            provider: "gemini-image",
          };
        }
      }
    } catch {
      // Fall through to next provider
    }
  }

  // Tier 2: OpenAI Images API
  const openaiKey = resolveConfiguredProviderKey("openai");
  if (openaiKey) {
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
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${openaiKey}`,
        },
        signal: ctrl.signal,
        body: JSON.stringify({
          model: "gpt-image-1",
          prompt: fullPrompt,
          size,
          n: 1,
        }),
      });
      clearTimeout(timer);
      if (res.ok) {
        const data = (await res.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
        const item = data.data?.[0];
        if (item?.b64_json) {
          const buf = Buffer.from(item.b64_json, "base64");
          const saved = writeAssetFile(buf, "image/png", options.savePath, options.cwd, embedDataUrl);
          return {
            ok: true,
            ...saved,
            mimeType: "image/png",
            bytes: buf.length,
            provider: "openai-image",
          };
        }
      }
    } catch {
      // Fall through to next provider
    }
  }

  // Tier 3: OpenRouter Multimodal Image Generation
  const openrouterKey = resolveConfiguredProviderKey("openrouter");
  if (openrouterKey) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 30_000);
      const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${openrouterKey}`,
        },
        signal: ctrl.signal,
        body: JSON.stringify({
          model: "google/gemini-2.5-flash-image-preview",
          modalities: ["image", "text"],
          messages: [{ role: "user", content: fullPrompt }],
        }),
      });
      clearTimeout(timer);
      if (res.ok) {
        const data = (await res.json()) as {
          choices?: Array<{
            message?: { images?: Array<{ image_url?: { url?: string } }> };
          }>;
        };
        const imgUrl = data.choices?.[0]?.message?.images?.[0]?.image_url?.url || "";
        const m = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(imgUrl);
        if (m) {
          const mime = m[1];
          const buf = Buffer.from(m[2], "base64");
          const saved = writeAssetFile(buf, mime, options.savePath, options.cwd, embedDataUrl);
          return {
            ok: true,
            ...saved,
            mimeType: mime,
            bytes: buf.length,
            provider: "openrouter-image",
          };
        }
      }
    } catch {
      // Fall through to Wikimedia Commons photography
    }
  }

  // Tier 4: Zero-key Curated High-Resolution Photography (Wikimedia Commons Official API)
  try {
    const queries = [
      buildPhotoSearchKeywords(prompt, options.style),
      buildPhotoSearchKeywords(prompt, undefined),
    ];
    const wantPortrait = options.aspectRatio === "3:4" || options.aspectRatio === "9:16";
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
            {
              title?: string;
              imageinfo?: Array<{
                url?: string;
                thumburl?: string;
                mime?: string;
                width?: number;
                height?: number;
              }>;
            }
          >;
        };
      };
      const promptLower = prompt.toLowerCase();
      const junkTerms = [
        "map", "diagram", "flag", "logo", "icon", "coat_of_arms", "coat of arms",
        "chart", "stamp", "bird", "wing", "feather", "tower", "cathedral",
        "packaging", "cartoon", "drawing", "sketch", "blueprint", "patent",
      ].filter((term) => !promptLower.includes(term.replace(/_/g, " ")));
      const isJunkTitle = (title: string): boolean => {
        const tl = title.toLowerCase();
        return junkTerms.some((term) => tl.includes(term));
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
          if (aMatch !== bMatch) return bMatch - aMatch;
          return b.width * b.height - a.width * a.height;
        });

      const best = candidates[0];
      if (!best) continue;

      const dlCtrl = new AbortController();
      const dlTimer = setTimeout(() => dlCtrl.abort(), 12_000);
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
    }
    return {
      ok: false,
      error:
        "Could not generate or fetch a matching visual asset. Configure a Gemini/OpenAI/OpenRouter API key in Providers Hub for custom AI image generation, or retry with simpler English visual keywords.",
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Failed to generate visual asset",
    };
  }
}
