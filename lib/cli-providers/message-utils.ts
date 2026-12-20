import "server-only";

import crypto from "node:crypto";
import type { AcpImageBlock } from "./types";

export function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (part && typeof part === "object" && "text" in part) {
        const txt = (part as { text?: unknown }).text;
        return typeof txt === "string" ? txt : "";
      }
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

export function extractImageBlocksFromContent(content: unknown): AcpImageBlock[] {
  if (!Array.isArray(content)) return [];
  const out: AcpImageBlock[] = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    const rec = part as { type?: string; image_url?: { url?: string } | string };
    if (rec.type !== "image_url") continue;
    const rawUrl =
      typeof rec.image_url === "string"
        ? rec.image_url
        : typeof rec.image_url?.url === "string"
          ? rec.image_url.url
          : "";
    const m = rawUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i);
    if (!m) continue;
    const mimeType = m[1].toLowerCase() === "image/jpg" ? "image/jpeg" : m[1].toLowerCase();
    const data = m[2];
    if (data.length > 0 && data.length <= 4_500_000) {
      out.push({ type: "image", data, mimeType });
    }
  }
  return out;
}

export function collectRecentImageBlocks(messages: unknown[], maxImages = 2): AcpImageBlock[] {
  const collected: AcpImageBlock[] = [];
  for (let i = messages.length - 1; i >= 0 && collected.length < maxImages; i--) {
    const msg = messages[i];
    if (!msg || typeof msg !== "object") continue;
    const imgs = extractImageBlocksFromContent((msg as { content?: unknown }).content);
    for (let j = imgs.length - 1; j >= 0 && collected.length < maxImages; j--) {
      collected.unshift(imgs[j]);
    }
  }
  return collected;
}

export function computeConversationAnchor(messages: unknown[]): string {
  const h = crypto.createHash("sha256");
  let sawSystem = false;
  let sawFirstUser = false;
  for (const m of messages) {
    if (!m || typeof m !== "object") continue;
    const rec = m as { role?: string; content?: unknown };
    const text = extractText(rec.content).trim();
    if (!sawSystem && rec.role === "system") {
      sawSystem = true;
      h.update("sys:");
      h.update(text.slice(0, 240));
      h.update("\n");
    } else if (
      !sawFirstUser &&
      rec.role === "user" &&
      text &&
      !text.startsWith("[Attached live screenshot")
    ) {
      sawFirstUser = true;
      h.update("u0:");
      h.update(text.slice(0, 1000));
      h.update("\n");
      break;
    }
  }
  return h.digest("hex");
}

export function buildToolCallNameMap(messages: unknown[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const m of messages) {
    if (!m || typeof m !== "object") continue;
    const rec = m as {
      role?: string;
      tool_calls?: Array<{ id?: string; function?: { name?: string } }>;
    };
    if (rec.role !== "assistant" || !Array.isArray(rec.tool_calls)) continue;
    for (const tc of rec.tool_calls) {
      if (tc?.id && tc.function?.name) {
        map.set(tc.id, tc.function.name);
      }
    }
  }
  return map;
}

export function computeMessageSignature(msg: unknown): string {
  if (!msg || typeof msg !== "object") return "";
  const rec = msg as {
    role?: string;
    tool_call_id?: string;
    content?: unknown;
    tool_calls?: Array<{ id?: string; function?: { name?: string } }>;
  };
  const role = rec.role || "";
  if (role === "tool" && typeof rec.tool_call_id === "string" && rec.tool_call_id.trim()) {
    return `tool:${rec.tool_call_id.trim()}`;
  }
  const h = crypto.createHash("sha256");
  h.update(`${role}:`);
  const txt = extractText(rec.content).trim();
  h.update(`${txt.length}:${txt.slice(0, 1500)}`);
  if (Array.isArray(rec.tool_calls) && rec.tool_calls.length > 0) {
    h.update(`|tc:${rec.tool_calls.map((c) => c.id || c.function?.name || "").join(",")}`);
  }
  return `${role}:${h.digest("hex").slice(0, 24)}`;
}
