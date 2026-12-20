import type { PreviewFailedRequest } from "./types";

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message?: string };
}

export class EphemeralCdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (val: Record<string, unknown>) => void; reject: (err: Error) => void }
  >();
  public consoleErrors: string[] = [];
  public pageErrors: string[] = [];
  public failedRequests: PreviewFailedRequest[] = [];
  private requestUrls = new Map<string, { url: string; method?: string }>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    this.ws.addEventListener("message", (ev) => {
      try {
        const raw =
          typeof ev.data === "string"
            ? ev.data
            : Buffer.from(ev.data as ArrayBuffer).toString("utf8");
        this.handleMessage(JSON.parse(raw) as CdpMessage);
      } catch {
        // Ignore malformed CDP event frame
      }
    });
  }

  private handleMessage(msg: CdpMessage): void {
    if (typeof msg.id === "number") {
      const waiter = this.pending.get(msg.id);
      if (!waiter) return;
      this.pending.delete(msg.id);
      if (msg.error) waiter.reject(new Error(msg.error.message || "CDP command error"));
      else waiter.resolve(msg.result ?? {});
      return;
    }
    if (!msg.method || !msg.params) return;

    if (msg.method === "Runtime.consoleAPICalled") this.handleConsoleEvent(msg.params);
    else if (msg.method === "Runtime.exceptionThrown") this.handleExceptionEvent(msg.params);
    else if (msg.method === "Network.requestWillBeSent") this.handleRequestStart(msg.params);
    else if (msg.method === "Network.responseReceived") this.handleResponseReceived(msg.params);
    else if (msg.method === "Network.loadingFailed") this.handleLoadingFailed(msg.params);
  }

  private handleConsoleEvent(params: Record<string, unknown>): void {
    if (String(params.type ?? "") !== "error" || this.consoleErrors.length >= 15) return;
    const args = Array.isArray(params.args) ? params.args : [];
    const text = args
      .map((a) => {
        const rec = a as { value?: unknown; description?: string };
        return typeof rec.value === "string"
          ? rec.value
          : rec.description || JSON.stringify(rec.value ?? "");
      })
      .join(" ")
      .trim();
    if (text) this.consoleErrors.push(text.slice(0, 260));
  }

  private handleExceptionEvent(params: Record<string, unknown>): void {
    if (this.pageErrors.length >= 15) return;
    const details = (params.exceptionDetails ?? {}) as {
      text?: string;
      exception?: { description?: string };
    };
    const desc = (details.exception?.description || details.text || "Uncaught exception").trim();
    if (desc) this.pageErrors.push(desc.slice(0, 260));
  }

  private handleRequestStart(params: Record<string, unknown>): void {
    const reqId = String(params.requestId || "");
    const req = (params.request ?? {}) as { url?: string; method?: string };
    if (reqId && req.url) this.requestUrls.set(reqId, { url: req.url, method: req.method });
  }

  private handleResponseReceived(params: Record<string, unknown>): void {
    if (this.failedRequests.length >= 15) return;
    const resp = (params.response ?? {}) as { url?: string; status?: number; statusText?: string };
    const status = Number(resp.status || 0);
    if (status < 400) return;
    const reqInfo = this.requestUrls.get(String(params.requestId || ""));
    this.failedRequests.push({
      url: String(resp.url || reqInfo?.url || "").slice(0, 200),
      status,
      method: reqInfo?.method,
      reason: `HTTP ${status}${resp.statusText ? ` ${resp.statusText}` : ""}`,
    });
  }

  private handleLoadingFailed(params: Record<string, unknown>): void {
    if (this.failedRequests.length >= 15) return;
    const errText = String(params.errorText || "Network error");
    if (/ERR_ABORTED/i.test(errText) || params.canceled) return;
    const reqInfo = this.requestUrls.get(String(params.requestId || ""));
    this.failedRequests.push({
      url: String(reqInfo?.url || "unknown").slice(0, 200),
      method: reqInfo?.method,
      reason: errText.slice(0, 140),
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
