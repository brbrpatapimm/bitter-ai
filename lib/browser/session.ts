import "server-only";

import { getCdpPool } from "./pool";
import type { CdpPoolSession } from "./types";

const SPECIAL_KEY_MAP: Record<string, { key: string; code: string; vk: number; text?: string }> = {
  enter: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
  return: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
  tab: { key: "Tab", code: "Tab", vk: 9 },
  escape: { key: "Escape", code: "Escape", vk: 27 },
  esc: { key: "Escape", code: "Escape", vk: 27 },
  backspace: { key: "Backspace", code: "Backspace", vk: 8 },
  delete: { key: "Delete", code: "Delete", vk: 46 },
  del: { key: "Delete", code: "Delete", vk: 46 },
  space: { key: " ", code: "Space", vk: 32, text: " " },
  arrowup: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
  up: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
  down: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
  left: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
  right: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
  home: { key: "Home", code: "Home", vk: 36 },
  end: { key: "End", code: "End", vk: 35 },
  pageup: { key: "PageUp", code: "PageUp", vk: 33 },
  pagedown: { key: "PageDown", code: "PageDown", vk: 34 },
};

const MODIFIER_BITS: Record<string, number> = {
  alt: 1,
  ctrl: 2,
  control: 2,
  meta: 4,
  cmd: 4,
  win: 4,
  shift: 8,
};

function computeModifierMask(parts: string[]): number {
  let modifiers = 0;
  for (let i = 0; i < parts.length - 1; i++) {
    modifiers |= MODIFIER_BITS[parts[i].toLowerCase()] ?? 0;
  }
  return modifiers;
}

function parseKeyCombo(combo: string) {
  const parts = combo
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;

  const modifiers = computeModifierMask(parts);
  const mainKeyRaw = parts[parts.length - 1];
  const low = mainKeyRaw.toLowerCase();
  const spec = SPECIAL_KEY_MAP[low];
  const isSingleChar = mainKeyRaw.length === 1;
  const key = spec?.key ?? mainKeyRaw;
  const code =
    spec?.code ?? (isSingleChar && /[a-z]/i.test(mainKeyRaw) ? `Key${mainKeyRaw.toUpperCase()}` : mainKeyRaw);
  const vk = spec?.vk ?? (isSingleChar ? mainKeyRaw.toUpperCase().charCodeAt(0) : 0);
  const text = spec?.text ?? (modifiers === 0 && isSingleChar ? mainKeyRaw : undefined);

  return { modifiers, low, key, code, vk, text };
}

export class CdpSession implements CdpPoolSession {
  private ws: WebSocket;
  private wsUrl: string;
  private closed = false;
  private nextId = 1;
  private pending = new Map<
    number,
    {
      resolve: (val: Record<string, unknown>) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  private constructor(ws: WebSocket, wsUrl: string) {
    this.ws = ws;
    this.wsUrl = wsUrl;
    ws.addEventListener("message", (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          id?: number;
          result?: Record<string, unknown>;
          error?: { message?: string };
        };
        if (typeof msg.id === "number" && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.error) p.reject(new Error(msg.error.message || "CDP error"));
          else p.resolve(msg.result ?? {});
        }
      } catch {
        // Ignore malformed event frames
      }
    });
    ws.addEventListener("close", () => {
      this.closed = true;
      const pool = getCdpPool();
      const entry = pool.get(this.wsUrl);
      if (entry?.session === this) {
        clearTimeout(entry.idleTimer);
        pool.delete(this.wsUrl);
      }
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error("CDP WebSocket closed"));
      }
      this.pending.clear();
    });
  }

  public isOpen(): boolean {
    return !this.closed && this.ws.readyState === WebSocket.OPEN;
  }

  static async acquire(wsUrl: string, timeoutMs = 4000): Promise<CdpSession> {
    const pool = getCdpPool();
    const existing = pool.get(wsUrl);
    if (existing && existing.session.isOpen()) {
      clearTimeout(existing.idleTimer);
      existing.idleTimer = setTimeout(() => existing.session.forceClose(), 90_000);
      existing.idleTimer.unref?.();
      return existing.session as CdpSession;
    }
    if (existing) {
      clearTimeout(existing.idleTimer);
      pool.delete(wsUrl);
    }

    const session = await CdpSession.connect(wsUrl, timeoutMs);
    const idleTimer = setTimeout(() => session.forceClose(), 90_000);
    idleTimer.unref?.();
    pool.set(wsUrl, { session, idleTimer });
    return session;
  }

  static connect(wsUrl: string, timeoutMs = 4000): Promise<CdpSession> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          // Ignore
        }
        reject(new Error("Timed out connecting to browser CDP WebSocket"));
      }, timeoutMs);

      ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve(new CdpSession(ws, wsUrl));
        },
        { once: true }
      );
      ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error("Failed to open browser CDP WebSocket"));
        },
        { once: true }
      );
    });
  }

  send(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 6000
  ): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP method ${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error("CDP send failed"));
      }
    });
  }

  async evalJson<T>(expression: string, timeoutMs = 6000): Promise<T | null> {
    const res = await this.send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
      timeoutMs
    );
    const resultObj = res.result as { value?: T } | undefined;
    return resultObj?.value ?? null;
  }

  async evalDetailed(
    expression: string,
    timeoutMs = 10_000
  ): Promise<{ ok: boolean; value?: unknown; error?: string }> {
    const res = await this.send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
      timeoutMs
    );
    const exc = res.exceptionDetails as
      | { text?: string; exception?: { description?: string; value?: unknown } }
      | undefined;
    if (exc) {
      const msg =
        exc.exception?.description ||
        (exc.exception?.value !== undefined ? String(exc.exception.value) : "") ||
        exc.text ||
        "JavaScript evaluation threw an exception";
      return { ok: false, error: msg.slice(0, 1200) };
    }
    const resultObj = res.result as { value?: unknown; description?: string } | undefined;
    return { ok: true, value: resultObj?.value ?? resultObj?.description ?? null };
  }

  async dispatchMouseClick(
    x: number,
    y: number,
    button: "left" | "right" | "double" = "left"
  ) {
    const cdpBtn = button === "right" ? "right" : "left";
    const clickCount = button === "double" ? 2 : 1;
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x,
      y,
      button: "none",
    });
    for (let i = 1; i <= clickCount; i++) {
      await this.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x,
        y,
        button: cdpBtn,
        clickCount: i,
      });
      await this.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x,
        y,
        button: cdpBtn,
        clickCount: i,
      });
    }
  }

  async dispatchKeyCombo(combo: string): Promise<void> {
    const parsed = parseKeyCombo(combo);
    if (!parsed) return;
    const { modifiers, low, key, code, vk, text } = parsed;

    if (modifiers === 2 && low === "a") {
      await this.evalJson(`(() => {
        const el = document.activeElement;
        if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && typeof el.select === 'function') {
          el.select();
          return true;
        }
        try { document.execCommand('selectAll', false, null); return true; } catch { return false; }
      })()`);
    }

    await this.send("Input.dispatchKeyEvent", {
      type: text ? "keyDown" : "rawKeyDown",
      modifiers,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
      key,
      code,
      ...(text ? { text, unmodifiedText: text } : {}),
    });
    await this.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      modifiers,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
      key,
      code,
    });
  }

  close() {
    // Pooled WebSockets stay open for rapid reuse (auto-closed after 90s idle)
  }

  forceClose() {
    this.closed = true;
    const pool = getCdpPool();
    const entry = pool.get(this.wsUrl);
    if (entry?.session === this) {
      clearTimeout(entry.idleTimer);
      pool.delete(this.wsUrl);
    }
    try {
      this.ws.close();
    } catch {
      // Ignore
    }
  }
}
