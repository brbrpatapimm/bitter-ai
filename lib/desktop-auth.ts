import "server-only";

export interface DesktopAuthSlot {
  createdAt: number;
  status: "pending" | "ready" | "error";
  accessToken?: string;
  refreshToken?: string;
  error?: string;
}

const TTL_MS = 5 * 60 * 1000;

declare global {
  var __bitterDesktopAuth: Map<string, DesktopAuthSlot> | undefined;
}

function getStore(): Map<string, DesktopAuthSlot> {
  if (!globalThis.__bitterDesktopAuth) {
    globalThis.__bitterDesktopAuth = new Map<string, DesktopAuthSlot>();
  }
  const now = Date.now();
  for (const [key, slot] of globalThis.__bitterDesktopAuth.entries()) {
    if (now - slot.createdAt > TTL_MS) {
      globalThis.__bitterDesktopAuth.delete(key);
    }
  }
  return globalThis.__bitterDesktopAuth;
}

export function createDesktopHandoff(id: string): void {
  getStore().set(id, { createdAt: Date.now(), status: "pending" });
}

export function hasPendingDesktopHandoff(id: string): boolean {
  const slot = getStore().get(id);
  return Boolean(slot && slot.status === "pending");
}

export function completeDesktopHandoff(
  id: string,
  accessToken: string,
  refreshToken: string
): boolean {
  const store = getStore();
  if (!store.has(id)) return false;
  store.set(id, {
    createdAt: Date.now(),
    status: "ready",
    accessToken,
    refreshToken,
  });
  return true;
}

export function failDesktopHandoff(id: string, error: string): void {
  const store = getStore();
  if (!store.has(id)) return;
  store.set(id, { createdAt: Date.now(), status: "error", error });
}

export function pollDesktopHandoff(id: string): DesktopAuthSlot | null {
  const store = getStore();
  const slot = store.get(id);
  if (!slot) return null;
  if (slot.status === "ready" || slot.status === "error") {
    store.delete(id);
  }
  return slot;
}
