import "server-only";

import type OpenAI from "openai";
import { normalizeCliError, spawnProviderProcess } from "./runtime";
import { extractStreamEvent, makeContentChunk, makeFinishChunk } from "./stream-parsers";
import type { CliProviderKind } from "./types";

function isJsonStreamKind(kind: CliProviderKind): boolean {
  return kind === "antigravity" || kind === "gemini-cli" || kind === "codex-cli";
}

export async function runCliText(
  kind: CliProviderKind,
  model: string,
  prompt: string,
  extraEnv?: Record<string, string>,
  signal?: AbortSignal | null
): Promise<string> {
  return new Promise((resolve, reject) => {
    const { child, writeStdin } = spawnProviderProcess(kind, model, prompt, extraEnv);
    const jsonMode = isJsonStreamKind(kind);
    let stdoutBuf = "";
    let stderrBuf = "";
    const textParts: string[] = [];
    let fallbackFinal = "";
    let streamError = "";

    const onAbort = () => {
      try {
        child.kill();
      } catch {
        // Ignore
      }
      reject(new Error("Request aborted"));
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    const consumeJsonLine = (line: string) => {
      const ev = extractStreamEvent(kind, line);
      if (!ev) return;
      if (ev.delta) textParts.push(ev.delta);
      if (ev.finalResponse) fallbackFinal = ev.finalResponse;
      if (ev.error) streamError = ev.error;
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      const str = chunk.toString("utf8");
      if (jsonMode) {
        stdoutBuf += str;
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() ?? "";
        for (const line of lines) consumeJsonLine(line);
      } else {
        textParts.push(str);
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      stderrBuf += chunk.toString("utf8");
    });

    child.on("error", (err) => {
      signal?.removeEventListener("abort", onAbort);
      reject(err);
    });

    child.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      if (jsonMode && stdoutBuf.trim()) consumeJsonLine(stdoutBuf);
      const combined = (textParts.join("") || fallbackFinal).trim();
      if (streamError && !combined) {
        reject(new Error(streamError));
        return;
      }
      if ((code ?? 0) !== 0 && !combined) {
        reject(new Error(normalizeCliError(kind, stderrBuf, code ?? 1)));
        return;
      }
      if (!combined) {
        reject(new Error(normalizeCliError(kind, stderrBuf || "Empty response", code ?? 0)));
        return;
      }
      resolve(combined);
    });

    if (writeStdin) child.stdin?.write(prompt);
    child.stdin?.end();
  });
}

export async function* streamCliChunks(
  kind: CliProviderKind,
  model: string,
  prompt: string,
  extraEnv?: Record<string, string>,
  signal?: AbortSignal | null
): AsyncGenerator<OpenAI.Chat.Completions.ChatCompletionChunk> {
  const meta = {
    id: `chatcmpl-${kind}-${Date.now()}`,
    created: Math.floor(Date.now() / 1000),
    model,
  };
  const { child, writeStdin } = spawnProviderProcess(kind, model, prompt, extraEnv);
  const jsonMode = isJsonStreamKind(kind);

  const queue: string[] = [];
  let stderrBuf = "";
  let stdoutBuf = "";
  let fallbackFinal = "";
  let streamError = "";
  let done = false;
  let exitCode = 0;
  let spawnedErr: Error | null = null;
  let emittedAny = false;
  let wake: (() => void) | null = null;

  const notify = () => {
    if (!wake) return;
    const fn = wake;
    wake = null;
    fn();
  };

  const onAbort = () => {
    try {
      child.kill();
    } catch {
      // Ignore
    }
    spawnedErr = new Error("Request aborted");
    done = true;
    notify();
  };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }

  const consumeJsonLine = (line: string) => {
    const ev = extractStreamEvent(kind, line);
    if (!ev) return;
    if (ev.delta) {
      queue.push(ev.delta);
      notify();
    }
    if (ev.finalResponse) fallbackFinal = ev.finalResponse;
    if (ev.error) streamError = ev.error;
  };

  child.stdout?.on("data", (chunk: Buffer) => {
    const str = chunk.toString("utf8");
    if (jsonMode) {
      stdoutBuf += str;
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? "";
      for (const line of lines) consumeJsonLine(line);
    } else if (str) {
      queue.push(str);
      notify();
    }
  });

  child.stderr?.on("data", (chunk: Buffer) => {
    stderrBuf += chunk.toString("utf8");
  });

  child.on("error", (err) => {
    spawnedErr = err;
    done = true;
    notify();
  });

  child.on("close", (code) => {
    exitCode = code ?? 0;
    if (jsonMode && stdoutBuf.trim()) consumeJsonLine(stdoutBuf);
    if (!emittedAny && queue.length === 0 && fallbackFinal) {
      queue.push(fallbackFinal);
    }
    done = true;
    notify();
  });

  if (writeStdin) child.stdin?.write(prompt);
  child.stdin?.end();

  try {
    while (!done || queue.length > 0) {
      while (queue.length > 0) {
        const text = queue.shift()!;
        emittedAny = true;
        yield makeContentChunk(meta, text);
      }
      if (!done) {
        await new Promise<void>((r) => {
          wake = r;
        });
      }
    }

    if (spawnedErr) throw spawnedErr;
    if (streamError && !emittedAny) throw new Error(streamError);
    if ((exitCode !== 0 && !emittedAny) || !emittedAny) {
      throw new Error(normalizeCliError(kind, stderrBuf, exitCode));
    }

    yield makeFinishChunk(meta, "stop");
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}
