#!/usr/bin/env node
import { Command } from "commander";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import {
  CONFIG_PATH,
  executeHeadlessRun,
  loadConfig,
  promptQuestion,
  readStdinIfPiped,
  saveConfig,
} from "./headless-runner.js";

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
    saveConfig({ url: baseUrl, token, model: data.profile?.default_model || "balanced" });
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
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.token}` },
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
      if (opts.file) parts.push(fs.readFileSync(path.resolve(opts.file), "utf8").trim());
      const stdinText = await readStdinIfPiped();
      if (stdinText) parts.push(stdinText);
      if (task?.trim()) parts.push(task.trim());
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
        if (opts.output) fs.writeFileSync(path.resolve(opts.output), jsonOut, "utf8");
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
    if (opts.json) return console.log(JSON.stringify(data, null, 2));
    if (data.checkpoints.length === 0) return console.log(`Tidak ada checkpoint untuk ${data.cwd}`);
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
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.token}` },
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
    if (opts.json) return console.log(JSON.stringify(body, null, 2));
    const restored = Array.isArray(body.restored) ? body.restored.length : 0;
    const deleted = Array.isArray(body.deleted) ? body.deleted.length : 0;
    console.log(`Rollback ${String(body.checkpointId ?? "latest")}: ${restored} restored, ${deleted} removed.`);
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
    if (opts.json) return console.log(JSON.stringify(data, null, 2));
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
