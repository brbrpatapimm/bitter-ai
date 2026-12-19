#!/usr/bin/env node
import { Command } from "commander";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

interface BitterConfig {
  url: string;
  token: string;
  model?: string;
}

interface ParsedSseEvent {
  event: string;
  data: Record<string, unknown>;
}

interface HeadlessSummary {
  ok: boolean;
  exitCode: number;
  conversationId?: string;
  modelUsed?: string;
  text: string;
  toolCalls: Array<Record<string, unknown>>;
  proposals: Array<Record<string, unknown>>;
  commands: Array<Record<string, unknown>>;
  errors: string[];
}

const CONFIG_DIR = path.join(os.homedir(), ".bitter");
const CONFIG_PATH = path.join(CONFIG_DIR, "config.json");

function loadConfig(modelOverride?: string): BitterConfig {
  let fileCfg: Partial<BitterConfig> = {};
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      fileCfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")) as Partial<BitterConfig>;
    } catch {
      fileCfg = {};
    }
  }
  const url = (process.env.BITTER_URL || fileCfg.url || "http://localhost:3000").replace(
    /\/+$/,
    ""
  );
  const token = (process.env.BITTER_TOKEN || fileCfg.token || "").trim();
  const model = (modelOverride || process.env.BITTER_MODEL || fileCfg.model || "").trim() || undefined;
  return { url, token, model };
}

function saveConfig(cfg: BitterConfig): void {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), { mode: 0o600 });
}

function promptQuestion(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

async function readStdinIfPiped(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}

function parseSseFrame(rawFrame: string): ParsedSseEvent | null {
  const normalized = rawFrame.replace(/\r\n/g, "\n").trim();
  if (!normalized) return null;

  let eventName = "message";
  const dataLines: string[] = [];
  for (const line of normalized.split("\n")) {
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trim());
    }
  }
  if (dataLines.length === 0) return null;
  const joined = dataLines.join("\n");
  try {
    const parsed = JSON.parse(joined) as unknown;
    const data =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : { value: parsed };
    return { event: eventName, data };
  } catch {
    return { event: eventName, data: { raw: joined } };
  }
}

async function executeHeadlessRun(
  cfg: BitterConfig,
  opts: {
    prompt: string;
    conversationId?: string;
    format: "text" | "json" | "jsonl";
    mode: "build" | "plan";
    effort?: string;
    cwd?: string;
    quiet?: boolean;
  }
): Promise<HeadlessSummary> {
  const executionMode = opts.mode === "plan" ? "plan" : "auto";
  const resolvedCwd = opts.cwd ? path.resolve(opts.cwd) : undefined;

  const res = await fetch(`${cfg.url}/api/chat`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.token}`,
    },
    body: JSON.stringify({
      conversationId: opts.conversationId,
      message: opts.prompt,
      modelPreset: cfg.model || undefined,
      executionMode,
      ...(opts.effort ? { effort: opts.effort } : {}),
      ...(resolvedCwd ? { localContext: { enabled: true, cwd: resolvedCwd } } : {}),
    }),
  });

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => res.statusText);
    return {
      ok: false,
      exitCode: 1,
      conversationId: opts.conversationId,
      text: "",
      toolCalls: [],
      proposals: [],
      commands: [],
      errors: [`HTTP ${res.status}: ${errText}`],
    };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let activeConvId = opts.conversationId;
  let modelUsed: string | undefined;
  let fullText = "";
  let receivedDone = false;
  const toolCalls: Array<Record<string, unknown>> = [];
  const proposals: Array<Record<string, unknown>> = [];
  const commands: Array<Record<string, unknown>> = [];
  const errors: string[] = [];

  const handleEvent = (ev: ParsedSseEvent) => {
    if (opts.format === "jsonl") {
      process.stdout.write(`${JSON.stringify(ev)}\n`);
    }

    if (ev.event === "meta" && typeof ev.data.conversationId === "string") {
      activeConvId = ev.data.conversationId;
    } else if (ev.event === "delta" && typeof ev.data.text === "string") {
      fullText += ev.data.text;
      if (opts.format === "text") {
        process.stdout.write(ev.data.text);
      }
    } else if (ev.event === "replace_text" && typeof ev.data.text === "string") {
      fullText = ev.data.text;
    } else if (ev.event === "tool_call") {
      toolCalls.push(ev.data);
      if (opts.format === "text" && !opts.quiet) {
        const name = String(ev.data.name ?? "tool");
        const target = typeof ev.data.path === "string" ? ` (${ev.data.path})` : "";
        process.stderr.write(`[tool] ${name}${target}\n`);
      }
    } else if (ev.event === "proposal") {
      proposals.push(ev.data);
      if (opts.format === "text" && !opts.quiet) {
        process.stderr.write(`[diff proposal] ${String(ev.data.path ?? "")}\n`);
      }
    } else if (ev.event === "command_request") {
      commands.push(ev.data);
      if (opts.format === "text" && !opts.quiet) {
        process.stderr.write(`[command request] ${String(ev.data.command ?? "")}\n`);
      }
    } else if (ev.event === "error") {
      const msg = typeof ev.data.message === "string" ? ev.data.message : JSON.stringify(ev.data);
      errors.push(msg);
      if (opts.format === "text") {
        process.stderr.write(`\nError: ${msg}\n`);
      }
    } else if (ev.event === "done") {
      receivedDone = true;
      if (typeof ev.data.conversationId === "string") activeConvId = ev.data.conversationId;
      if (typeof ev.data.modelUsed === "string") modelUsed = ev.data.modelUsed;
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.replace(/\r\n/g, "\n").split("\n\n");
    buffer = frames.pop() ?? "";
    for (const frame of frames) {
      const parsed = parseSseFrame(frame);
      if (parsed) handleEvent(parsed);
    }
  }

  if (buffer.trim()) {
    const tail = parseSseFrame(buffer);
    if (tail) handleEvent(tail);
  }

  if (opts.format === "text") {
    process.stdout.write("\n");
  }

  if (!receivedDone && errors.length === 0) {
    const message = "Chat stream ended before the done event.";
    errors.push(message);
    if (opts.format === "text") process.stderr.write(`Error: ${message}\n`);
  }
  const ok = errors.length === 0;
  return {
    ok,
    exitCode: ok ? 0 : 1,
    conversationId: activeConvId,
    modelUsed,
    text: fullText,
    toolCalls,
    proposals,
    commands,
    errors,
  };
}

const program = new Command();
program.name("bitter").description("Bitter AI Headless & Scripting CLI").version("0.2.0");

program
  .command("login")
  .description("Simpan token CLI dari halaman Settings")
  .option("--url <url>", "URL server Bitter AI", "http://localhost:3000")
  .option("--token <token>", "Token CLI personal (btr_...)")
  .action(async (opts: { url: string; token?: string }) => {
    const baseUrl = opts.url.replace(/\/+$/, "");
    let token = opts.token?.trim();
    if (!token) {
      console.log(`Buat token di: ${baseUrl}/app -> Settings -> API Token CLI`);
      token = await promptQuestion("Token CLI (btr_...): ");
    }

    const res = await fetch(`${baseUrl}/api/profile`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      console.error(`Login gagal (HTTP ${res.status}). Pastikan token valid.`);
      process.exitCode = 1;
      return;
    }

    const data = (await res.json()) as { profile?: { default_model?: string } };
    saveConfig({
      url: baseUrl,
      token,
      model: data.profile?.default_model || "balanced",
    });
    console.log(`Tersimpan di ${CONFIG_PATH}`);
  });

program
  .command("model <preset>")
  .description("Ganti preset model (smartest, balanced, fast, atau custom:<id>)")
  .action(async (preset: string) => {
    const cfg = loadConfig();
    if (!cfg.token) {
      console.error("Belum login. Set BITTER_TOKEN atau jalankan: bitter login");
      process.exitCode = 1;
      return;
    }
    const res = await fetch(`${cfg.url}/api/profile`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.token}`,
      },
      body: JSON.stringify({ default_model: preset }),
    });
    if (!res.ok) {
      console.error(`Gagal update model (HTTP ${res.status})`);
      process.exitCode = 1;
      return;
    }
    saveConfig({ ...cfg, model: preset });
    console.log(`Model aktif: ${preset}`);
  });

program
  .command("run [task]")
  .description("Jalankan satu tugas headless/scripting ke Bitter AI (mendukung stdin & -f/--file)")
  .option("-f, --file <path>", "Baca prompt/instruksi dari file")
  .option("--format <format>", "Format output: text | json | jsonl", "text")
  .option("--mode <mode>", "Mode eksekusi: build | plan", "build")
  .option("--effort <effort>", "Effort level: low | medium | high | max")
  .option("--cwd <dir>", "Working directory lokal yang diizinkan untuk agent")
  .option("--conversation <id>", "Lanjutkan conversationId tertentu")
  .option("--model <preset>", "Override model preset")
  .option("--output <file>", "Tulis hasil output ke file")
  .option("--quiet", "Sembunyikan log tool stderr di mode text")
  .action(
    async (
      task: string | undefined,
      opts: {
        file?: string;
        format: string;
        mode: string;
        effort?: string;
        cwd?: string;
        conversation?: string;
        model?: string;
        output?: string;
        quiet?: boolean;
      }
    ) => {
      const cfg = loadConfig(opts.model);
      if (!cfg.token) {
        console.error("Belum login. Set BITTER_TOKEN atau jalankan: bitter login");
        process.exitCode = 1;
        return;
      }

      const format: "text" | "json" | "jsonl" =
        opts.format === "json" || opts.format === "jsonl" ? opts.format : "text";
      const mode: "build" | "plan" = opts.mode === "plan" ? "plan" : "build";

      const parts: string[] = [];
      if (opts.file) {
        parts.push(fs.readFileSync(path.resolve(opts.file), "utf8").trim());
      }
      const stdinText = await readStdinIfPiped();
      if (stdinText) {
        parts.push(stdinText);
      }
      if (task?.trim()) {
        parts.push(task.trim());
      }
      const prompt = parts.filter(Boolean).join("\n\n");
      if (!prompt) {
        console.error("Prompt kosong. Berikan [task], --file <path>, atau pipe via stdin.");
        process.exitCode = 1;
        return;
      }

      const summary = await executeHeadlessRun(cfg, {
        prompt,
        conversationId: opts.conversation,
        format,
        mode,
        effort: opts.effort,
        cwd: opts.cwd,
        quiet: opts.quiet,
      });

      if (format === "json") {
        const jsonOut = `${JSON.stringify(summary, null, 2)}\n`;
        process.stdout.write(jsonOut);
        if (opts.output) {
          fs.writeFileSync(path.resolve(opts.output), jsonOut, "utf8");
        }
      } else if (opts.output) {
        fs.writeFileSync(path.resolve(opts.output), summary.text, "utf8");
      }

      if (!summary.ok) {
        if (format !== "text" && summary.errors.length > 0 && format !== "json") {
          process.stderr.write(`Error: ${summary.errors.join("; ")}\n`);
        }
        process.exitCode = 1;
      }
    }
  );

program
  .command("checkpoints")
  .description("Daftar auto-checkpoint workspace terbaru")
  .option("--cwd <dir>", "Working directory workspace")
  .option("--json", "Cetak output JSON mentah")
  .action(async (opts: { cwd?: string; json?: boolean }) => {
    const cfg = loadConfig();
    if (!cfg.token) {
      console.error("Belum login. Set BITTER_TOKEN atau jalankan: bitter login");
      process.exitCode = 1;
      return;
    }
    const query = opts.cwd ? `?cwd=${encodeURIComponent(path.resolve(opts.cwd))}` : "";
    const res = await fetch(`${cfg.url}/api/checkpoints${query}`, {
      headers: { Authorization: `Bearer ${cfg.token}` },
    });
    if (!res.ok) {
      console.error(`Gagal mengambil checkpoints (HTTP ${res.status})`);
      process.exitCode = 1;
      return;
    }
    const data = (await res.json()) as {
      cwd: string;
      checkpoints: Array<{ id: string; createdAt: string; label: string; fileCount: number }>;
    };
    if (opts.json) {
      console.log(JSON.stringify(data, null, 2));
      return;
    }
    if (data.checkpoints.length === 0) {
      console.log(`Tidak ada checkpoint untuk ${data.cwd}`);
      return;
    }
    for (const cp of data.checkpoints) {
      console.log(`${cp.id}  (${cp.fileCount} files)  ${cp.createdAt}  - ${cp.label}`);
    }
  });

program
  .command("rollback [checkpointId]")
  .description("Pulihkan file ke auto-checkpoint terakhir atau ID tertentu")
  .option("--cwd <dir>", "Working directory workspace")
  .option("--json", "Cetak output JSON mentah")
  .action(async (checkpointId: string | undefined, opts: { cwd?: string; json?: boolean }) => {
    const cfg = loadConfig();
    if (!cfg.token) {
      console.error("Belum login. Set BITTER_TOKEN atau jalankan: bitter login");
      process.exitCode = 1;
      return;
    }
    const res = await fetch(`${cfg.url}/api/checkpoints`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.token}`,
      },
      body: JSON.stringify({
        action: "rollback",
        ...(opts.cwd ? { cwd: path.resolve(opts.cwd) } : {}),
        ...(checkpointId ? { checkpointId } : {}),
      }),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      console.error(String(body.error || `Rollback gagal (HTTP ${res.status})`));
      process.exitCode = 1;
      return;
    }
    if (opts.json) {
      console.log(JSON.stringify(body, null, 2));
      return;
    }
    const restored = Array.isArray(body.restored) ? body.restored.length : 0;
    const deleted = Array.isArray(body.deleted) ? body.deleted.length : 0;
    console.log(
      `Rollback ${String(body.checkpointId ?? "latest")}: ${restored} restored, ${deleted} removed.`
    );
  });

program
  .command("doctor")
  .description("Jalankan diagnostik sistem Bitter AI")
  .option("--cwd <dir>", "Working directory workspace")
  .option("--json", "Cetak output JSON mentah")
  .action(async (opts: { cwd?: string; json?: boolean }) => {
    const cfg = loadConfig();
    if (!cfg.token) {
      console.error("Belum login. Set BITTER_TOKEN atau jalankan: bitter login");
      process.exitCode = 1;
      return;
    }
    const query = opts.cwd ? `?cwd=${encodeURIComponent(path.resolve(opts.cwd))}` : "";
    const res = await fetch(`${cfg.url}/api/doctor${query}`, {
      headers: { Authorization: `Bearer ${cfg.token}` },
    });
    if (!res.ok) {
      console.error(`Doctor check gagal (HTTP ${res.status})`);
      process.exitCode = 1;
      return;
    }
    const data = (await res.json()) as { report?: string };
    if (opts.json) {
      console.log(JSON.stringify(data, null, 2));
      return;
    }
    console.log(data.report || "Diagnostic completed.");
  });

program
  .command("chat")
  .description("Mulai sesi chat interaktif")
  .option("--cwd <dir>", "Working directory lokal")
  .action(async (opts: { cwd?: string }) => {
    const cfg = loadConfig();
    if (!cfg.token) {
      console.error("Belum login. Set BITTER_TOKEN atau jalankan: bitter login");
      process.exitCode = 1;
      return;
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    let convId: string | undefined;
    console.log("Bitter AI Chat (ketik 'exit' untuk keluar)");

    const ask = () => {
      rl.question("> ", async (line) => {
        const text = line.trim();
        if (!text || text === "exit" || text === "quit") {
          rl.close();
          return;
        }
        try {
          const summary = await executeHeadlessRun(cfg, {
            prompt: text,
            conversationId: convId,
            format: "text",
            mode: "build",
            cwd: opts.cwd,
          });
          convId = summary.conversationId;
        } catch (err) {
          console.error(err instanceof Error ? err.message : String(err));
        }
        ask();
      });
    };
    ask();
  });

program.parseAsync(process.argv).catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
