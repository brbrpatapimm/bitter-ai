import "server-only";
import fs from "fs";
import os from "os";
import path from "path";
import { getBitterDataDir } from "@/lib/mcp-store";
import { resolveGitHubAvatarUrl } from "@/lib/marketplace";

export type SkillSourceKind = "bitter" | "workspace" | "external";

export interface InstalledSkill {
  id: string;
  slug: string;
  name: string;
  description: string;
  sourceKind: SkillSourceKind;
  sourceLabel: string;
  sourceUrl?: string;
  avatarUrl?: string;
  installedAt?: string;
  filePath: string;
  enabled: boolean;
  removable: boolean;
  content: string;
}

interface SkillsStateFile {
  disabledIds: string[];
}

function getBitterSkillsDir(): string {
  const dir = path.join(getBitterDataDir(), "skills");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function getSkillsStatePath(): string {
  return path.join(getBitterDataDir(), "skills-state.json");
}

function readSkillsState(): SkillsStateFile {
  const p = getSkillsStatePath();
  if (!fs.existsSync(p)) return { disabledIds: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<SkillsStateFile>;
    return {
      disabledIds: Array.isArray(parsed.disabledIds)
        ? parsed.disabledIds.map((x) => String(x))
        : [],
    };
  } catch {
    return { disabledIds: [] };
  }
}

function writeSkillsState(state: SkillsStateFile): void {
  const target = getSkillsStatePath();
  const dir = path.dirname(target);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const uniqueTmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(uniqueTmp, JSON.stringify(state, null, 2), "utf8");
  try {
    fs.renameSync(uniqueTmp, target);
  } catch {
    fs.copyFileSync(uniqueTmp, target);
    try {
      fs.unlinkSync(uniqueTmp);
    } catch {
      // ignore temp cleanup errors
    }
  }
}

export function setSkillsEnabledBatch(
  updates: ReadonlyArray<{ id: string; enabled: boolean }>
): string[] {
  const state = readSkillsState();
  const set = new Set(state.disabledIds);
  for (const u of updates) {
    if (!u.id) continue;
    if (u.enabled) set.delete(u.id);
    else set.add(u.id);
  }
  const disabledIds = Array.from(set);
  writeSkillsState({ disabledIds });
  return disabledIds;
}

export function setSkillEnabled(skillId: string, enabled: boolean): void {
  setSkillsEnabledBatch([{ id: skillId, enabled }]);
}

function slugifySkill(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean || `skill-${Date.now()}`;
}

export function parseSkillMarkdown(raw: string, fallbackSlug: string): {
  name: string;
  description: string;
  body: string;
} {
  const normalized = raw.replace(/\r\n/g, "\n");
  let name = fallbackSlug;
  let description = "";
  let body = normalized;

  if (normalized.startsWith("---\n")) {
    const endIdx = normalized.indexOf("\n---", 4);
    if (endIdx !== -1) {
      const fm = normalized.slice(4, endIdx);
      body = normalized.slice(endIdx + 4).trim();
      const nameMatch = /^name:\s*(.+)$/im.exec(fm);
      if (nameMatch) {
        name = nameMatch[1].trim().replace(/^["']|["']$/g, "");
      }

      const fmLines = fm.split("\n");
      for (let i = 0; i < fmLines.length; i++) {
        const dm = /^description:\s*(.*)$/i.exec(fmLines[i]);
        if (!dm) continue;
        const inlineVal = dm[1].trim();
        if (
          inlineVal === ">" ||
          inlineVal === ">-" ||
          inlineVal === ">+" ||
          inlineVal === "|" ||
          inlineVal === "|+" ||
          inlineVal === "|-"
        ) {
          const isFolded = inlineVal === ">" || inlineVal === ">-" || inlineVal === ">+";
          const keepTrailingNewline = inlineVal === "|+" || inlineVal === ">+";
          const cont: string[] = [];
          for (let j = i + 1; j < fmLines.length; j++) {
            const line = fmLines[j];
            if (/^\s+/.test(line)) {
              // Indented line - add to content
              if (isFolded) {
                cont.push(line.trim());
              } else {
                // For literal, preserve the exact line including leading spaces (but trim trailing)
                cont.push(line.replace(/^\s+/, ""));
              }
            } else if (line.trim() === "") {
              if (cont.length > 0) {
                if (isFolded) {
                  cont.push("\n\n"); // Blank line = paragraph break for folded
                } else {
                  cont.push(""); // Blank line = empty line for literal
                }
              }
            } else {
              // Non-blank, non-indented line - end of description
              break;
            }
          }
          if (isFolded) {
            // Folded (>): join with spaces, but preserve paragraph breaks (double newlines)
            let result = "";
            for (let k = 0; k < cont.length; k++) {
              const item = cont[k];
              if (item === "\n\n") {
                // Paragraph break
                result = result.trimEnd() + "\n\n";
              } else {
                if (result && !result.endsWith("\n\n")) {
                  result += " ";
                }
                result += item;
              }
            }
            description = result.trim();
          } else {
            // Literal (|): preserve newlines exactly
            // cont already has "" for blank lines
            if (keepTrailingNewline) {
              description = cont.join("\n") + "\n";
            } else {
              description = cont.join("\n");
            }
            // Strip trailing newline if not |+
            if (!keepTrailingNewline) {
              description = description.replace(/\n$/, "");
            }
          }
        } else {
          description = inlineVal.replace(/^["']|["']$/g, "");
        }
        break;
      }
    }
  }

  if (!description) {
    const firstPara = body
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.length > 0 && !l.startsWith("#") && !l.startsWith("```"));
    description = (firstPara || "Custom agent skill instructions.").slice(0, 220);
  }

  return { name, description, body: normalized };
}

function scanSkillsInDirectory(
  baseDir: string,
  sourceKind: SkillSourceKind,
  sourceLabel: string,
  removable: boolean,
  disabledSet: Set<string>,
  out: InstalledSkill[],
  seenPaths: Set<string>
): void {
  if (!fs.existsSync(baseDir)) return;

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return;
  }

  // Case 1: Direct SKILL.md inside baseDir
  const directSkillFile = path.join(baseDir, "SKILL.md");
  if (fs.existsSync(directSkillFile) && !seenPaths.has(directSkillFile)) {
    seenPaths.add(directSkillFile);
    try {
      const raw = fs.readFileSync(directSkillFile, "utf8");
      const folderSlug = path.basename(baseDir);
      const parsed = parseSkillMarkdown(raw, folderSlug);
      const id = `${sourceKind}:${slugifySkill(sourceLabel)}:${slugifySkill(parsed.name || folderSlug)}`;
      out.push({
        id,
        slug: slugifySkill(parsed.name || folderSlug),
        name: parsed.name,
        description: parsed.description,
        sourceKind,
        sourceLabel,
        avatarUrl: resolveGitHubAvatarUrl([sourceLabel, parsed.name, folderSlug, directSkillFile]),
        filePath: directSkillFile,
        enabled: !disabledSet.has(id),
        removable,
        content: parsed.body,
      });
    } catch {
      // Skip unreadable file
    }
  }

  // Case 2: Subfolders `<baseDir>/<skill>/SKILL.md`
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillDir = path.join(baseDir, entry.name);
    const skillMd = path.join(skillDir, "SKILL.md");
    if (!fs.existsSync(skillMd) || seenPaths.has(skillMd)) continue;
    seenPaths.add(skillMd);

    try {
      const raw = fs.readFileSync(skillMd, "utf8");
      const parsed = parseSkillMarkdown(raw, entry.name);
      let sourceUrl: string | undefined;
      let installedAt: string | undefined;

      const metaPath = path.join(skillDir, ".bitter-skill.json");
      if (fs.existsSync(metaPath)) {
        try {
          const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as {
            sourceUrl?: string;
            installedAt?: string;
          };
          sourceUrl = meta.sourceUrl;
          installedAt = meta.installedAt;
        } catch {
          // Ignore invalid sidecar
        }
      }

      const id = `${sourceKind}:${slugifySkill(sourceLabel)}:${slugifySkill(entry.name)}`;
      out.push({
        id,
        slug: slugifySkill(entry.name),
        name: parsed.name,
        description: parsed.description,
        sourceKind,
        sourceLabel,
        sourceUrl,
        avatarUrl: resolveGitHubAvatarUrl([sourceUrl, sourceLabel, parsed.name, entry.name, skillMd]),
        installedAt,
        filePath: skillMd,
        enabled: !disabledSet.has(id),
        removable,
        content: parsed.body,
      });
    } catch {
      // Skip unreadable skill
    }
  }
}

interface BuiltinSkillDef {
  slug: string;
  name: string;
  description: string;
  triggers: RegExp[];
  content: string;
}

const BUILTIN_BITTER_SKILLS: BuiltinSkillDef[] = [
  {
    slug: "bitter-concise",
    name: "Bitter Concise",
    description:
      "Token-efficient concise communication (Bitter Concise): drops polite filler and fluff (~40% fewer output tokens) while preserving natural grammar, code blocks, file paths, and Auto-Clarity for explanations or safety warnings.",
    triggers: [],
    content: `---
name: Bitter Concise
description: Concise, zero-fluff communication with Auto-Clarity guardrails
---

# Bitter Concise Mode (Default To-The-Point Personality)

1. **Direct, concise, clear (singkat, padat, jelas)**:
   - Skip polite preambles ("Tentu, dengan senang hati...", "Sure! Here is...", "Great question!"), throat-clearing, rationale lectures ("Mengapa saya memilih..."), and repetitive wrap-up summaries.
   - Lead immediately with the direct answer, verdict, or action in the user's language (Indonesian or English).
2. **Natural format & smart table judgment**:
   - Default to crisp plain sentences (1–4 lines) or 2–5 short bullets. Do NOT reflexively open answers, status updates, or yes/no confirmations with a Markdown table.
   - Decide by your own judgment: use a compact table ONLY when structured side-by-side comparison or multi-column data genuinely makes the answer clearer than plain sentences/bullets.
   - Exploratory / conceptual Q&A: <=180 words (tight prose or short bullets unless the user asks for deep detail).
   - Code/build summaries: 3–5 short bullets (<=140 words — what changed, exact file paths, verification result).
   - Plans: <=220 words, tight bullets only (no multi-paragraph prose, no file-by-file essays).
   - Never ask a second round of clarifying questions after the user already answered — execute immediately.
3. **Preserve technical precision 100%**:
   - NEVER abbreviate, alter, or corrupt code blocks, inline backticks, file paths, URLs, terminal commands, or error messages.
4. **Auto-Clarity Guardrail**:
   - Only switch to detailed/long explanations when the user explicitly asks to learn/explain in detail, write an article/email/essay, or when stating security risks or irreversible destructive actions.`,
  },
  {
    slug: "systematic-debugging",
    name: "Systematic Debugging",
    description:
      "Root-cause debugging workflow: trace callers and data flow before editing, fix the root cause instead of symptoms, and verify with real checks.",
    triggers: [
      /\b(fix|bug|error|crash|gagal|rusak|debug|perbaiki|masalah|exception|broken|undefined|timeout|stuck|loop|overflow)\b/i,
    ],
    content: `---
name: Systematic Debugging
description: Root-cause debugging workflow before applying code edits
---

# Systematic Debugging Protocol

1. **Locate the root cause first** — NEVER guess or patch blindly:
   - Use \`search_code\` to find the exact error string, handler, or component.
   - Use \`find_symbol\` to inspect definitions and all callers/references.
   - Read the full relevant function before proposing edits; verify discovered local paths/apps from actual metadata/process command lines rather than generic folder names.
2. **Trace the actual execution path**:
   - Check input validation, async race conditions, state closures, Windows path/shell escaping, and edge cases.
   - On cross-version framework/game upgrades, verify runtime lifecycle invariants (e.g., UI render/blur hooks, init ordering) — not just method signatures.
   - Identify WHY the failure happens, not just where it surfaces.
3. **Apply a minimal, surgical root fix**:
   - Prefer \`edit_file\` over rewriting entire files with \`write_file\`.
   - Fix all affected call sites consistently.
4. **Verify objectively**:
   - Run \`run_verification\` (typecheck / lint / test) after editing and fix every reported issue before concluding.`,
  },
  {
    slug: "planning-and-spec",
    name: "Planning & Architecture Spec",
    description:
      "Structured architecture and multi-step implementation workflow for building new features, apps, or refactors cleanly.",
    triggers: [
      /\b(refactor|arsitektur|architecture|buatkan rencana|rencana implementasi|technical spec|migrate|migrasi)\b/i,
    ],
    content: `---
name: Planning & Architecture Spec
description: Structured multi-step design and implementation workflow
---

# Planning & Architecture Protocol

1. **Map the existing project first**:
   - Inspect \`<workspace_stack>\`, run \`list_files\`, and use \`get_dependency_graph\` to understand modules and hubs before writing code.
2. **Commit to a clear plan**:
   - Call \`update_plan\` with 3-7 concrete steps ordered from data/backend -> UI -> verification.
3. **Keep changes clean and modular**:
   - Match existing conventions, types, and design tokens.
   - Group related edits cleanly; avoid duplicating logic.
4. **Close the loop**:
   - Run \`run_verification\` after implementation and mark all plan steps \`done\`.`,
  },
  {
    slug: "verification-before-completion",
    name: "Verification Before Completion",
    description:
      "Never claim a fix, feature, or build works without running real verification checks (typecheck, lint, tests, or build) and confirming green output.",
    triggers: [
      /\b(verify|verifikasi|test|testing|build|compile|lint|typecheck|tsc|cek ulang|pastikan jalan|make sure)\b/i,
    ],
    content: `---
name: Verification Before Completion
description: Evidence-first verification gate before reporting completion
---

# Verification Gate

1. **No unverified claims**: Never say "done", "fixed", or "should work" until you have executed a real check.
2. **Run the project's native checks**:
   - Call \`run_verification(kind="auto")\` (or \`typecheck\`, \`lint\`, \`test\`, \`build\`) after any code modification.
3. **Self-correct autonomously**:
   - If a check fails, read the exact error lines, fix ALL reported issues with \`edit_file\`, and re-run verification until exit code is 0.
4. **Report concrete evidence**:
   - Mention the exact checks run and their results concisely in the final answer.`,
  },
  {
    slug: "windows-desktop-automation",
    name: "Windows Desktop Automation",
    description:
      "Fast, reliable background control for Windows desktop apps & browsers (Brave, Chrome, Google Forms, YouTube, Spotify, Discord, WhatsApp, VS Code, Notepad) via full CDP DOM + Persistent Worker.",
    triggers: [
      /\b(brave|chrome|edge|browser|cdp|youtube|spotify|discord|whatsapp|telegram|notepad|vlc|buka app|buka aplikasi|scroll|latar belakang|google form|google forms|kuisioner|kuesioner|formulir|isi form|tab baru|tutup app|close app)\b/i,
    ],
    content: `---
name: Windows Desktop Automation
description: Ultra-fast CDP browser DOM & persistent Windows desktop automation playbook
---

# Windows Desktop Automation Playbook

1. **NEVER install Playwright/Puppeteer or write external Node scripts to control Brave/Chrome!**
   - Bitter AI ALREADY has built-in zero-dependency **Full CDP (port 9222)** inside \`inspect_app_ui\` and \`control_app\` (\`whatsapp_send\`, \`google_forms_build\`, \`batch\`, \`eval_js\`, \`type_text\`, \`click_element\`, \`press_key\`, \`scroll\`, \`navigate_url\`, \`search_youtube\`, \`media\`, \`list_tabs\`, \`enable_browser_cdp\`).
   - Do NOT pollute the user's Downloads or workspace folder with \`npm init\`, \`playwright\`, or temp scripts!
2. **1-Call Built-in Web Macros (ALWAYS prefer these first for maximum speed!)**:
   - **WhatsApp Web**: call \`control_app(app="brave", action="whatsapp_send", contact="<name>", text="<message>")\` — searches the contact, opens the chat, verifies the header, sends the message, and verifies delivery in **1 call (~1.5s)**!
   - **Google Forms**: call \`control_app(app="brave", action="google_forms_build", form_title="...", form_description="...", questions=[{question: "...", options: ["Ya", "Tidak"]}])\` — creates the title, description, and up to 15 questions with options in **1 call (~4s)**!
   - **YouTube (videos & playlists)**: call \`control_app(app="brave", action="search_youtube", query="<query or playlist>", autoplay=true|false)\` — automatically supports playlists/mixes and verified playback!
3. **General Multi-step Web Tasks (Notion, Dashboards, Custom Forms)**:
   - First check if CDP is active via \`control_app(action="list_tabs")\`.
   - If CDP is OFF for a complex web task (like creating/filling a Google Form), call \`ask_user\` immediately with clickable choices (e.g. \`"Aktifkan Brave CDP sekarang & isi otomatis (Recommended)"\` vs \`"Berikan panduan / Apps Script saja"\`) so the user can click once.
   - If the user says *"aktifkan CDP"* / *"buatkan form sampai selesai"*, enable CDP with \`control_app(action="enable_browser_cdp", app="brave")\` AND **continue immediately in the same turn** to finish building/filling the form — do NOT stop halfway just to announce "CDP aktif"!
   - Once CDP is active, inspect the live DOM in <50ms with \`inspect_app_ui(app="brave", tab_match="<url/title keyword>")\`, then execute multi-step form creation/filling in **1-3 fast tool calls** using \`control_app(app="brave", action="batch", tab_match="...", steps=[...])\` or \`control_app(app="brave", action="eval_js", tab_match="...", script="...")\`.
4. **Navigating URLs in Brave or Chrome**:
   - NEVER split address-bar typing into \`press_key("ctrl+l")\` + \`type_text\`.
   - ALWAYS call \`control_app(app="brave", action="navigate_url", url="https://...", open_new_tab=true|false)\`.
4. **Playing / pausing / skipping media & app discovery**:
   - Media: \`control_app(app="<app>", action="media", media_action="play"|"pause"|"play_pause"|"next"|"previous"|"mute"|"volume_up"|"volume_down")\`.
   - Open any installed app: \`control_app(action="launch", target="<app name or URL>")\`; list apps: \`control_app(action="list_apps", search?)\`.
5. **Honesty, safety & verification**:
   - NEVER claim a task succeeded unless \`ok === true\` (and \`verifiedChanged !== false\`).
   - Routine form editing/typing/clicking runs automatically; sensitive actions (close app, payment, permanent delete, final form publish/submit) require user confirmation via \`QuestionDock\`.
   - Do NOT auto-capture screenshots after \`control_app\` unless explicitly requested.`,
  },
  {
    slug: "bitter-cli",
    name: "Bitter CLI",
    description:
      "Bitter CLI — Agent-native command-line automation for desktop software (GIMP, Blender, OBS Studio, LibreOffice, Inkscape, Audacity, Draw.io, Shotcut, Kdenlive, Obsidian, Calibre, ComfyUI, Godot, Everything) with proactive Python & CLI runtime auto-setup initiative.",
    triggers: [
      /\b(bitter-cli|bitter cli|cli-anything|cli-hub|cli hub|gimp|blender|obs studio|obs|libreoffice|inkscape|audacity|kdenlive|shotcut|draw\.?io|obsidian|calibre|freecad|krita|godot|comfyui|joplin|zotero|musescore|qgis|voidtools|everything search|rekam layar|screen record|edit gambar|edit foto|edit video|edit audio|convert pdf|konversi pdf|konversi dokumen|3d model|bikin diagram|buat diagram|transcribe audio|transkrip audio|bungkus jadi cli|turn into cli|agent-native cli)\b/i,
    ],
    content: `---
name: Bitter CLI
description: Layer-1 agent-native CLI control for desktop software with proactive Windows auto-setup initiative
---

# Bitter CLI — Proactive App Automation Playbook

Use **Bitter CLI harnesses (\`cli-anything-<app> --json\`)** as **Layer 1 (fastest, deterministic, zero-mouse-hijack background execution)** whenever the user wants to operate supported professional/desktop software (GIMP, Blender, OBS Studio, LibreOffice, Inkscape, Audacity, Kdenlive, Shotcut, Draw.io, Obsidian, Calibre, FreeCAD, Krita, Godot, ComfyUI, Joplin, Zotero, MuseScore, QGIS, Everything, etc.) or multi-tool creative/media workflows.

## 1. Fast 1-Call Environment Preflight (Windows PowerShell)
Before installing or guessing, run ONE fast check via \`run_command\`:
\`\`\`powershell
Get-Command cli-hub, python, py, uv, winget -ErrorAction SilentlyContinue | Select-Object Name, Source; try { $v = & python --version 2>&1; if ($LASTEXITCODE -eq 0) { $v } } catch {}; Get-Command cli-anything-* -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name
\`\`\`
- **Windows Trap Guard:** Ignore \`WindowsApps\\python3.exe\` (Microsoft Store stub). Require real \`python.exe\` or \`py -3\` with Python **3.10+**.

## 2. Proactive Initiative — NEVER Give Up When Python or Tools Are Missing!
Be an **agent with initiative**, not a passive error reporter:

### Case A — Target app CLI (\`cli-anything-<app>\`) is ALREADY installed
- Execute directly with \`--json\` (e.g. \`cli-anything-gimp --json ...\`, \`cli-anything-obs-studio --json ...\`). Use \`--help\` only if unsure of exact subcommands.

### Case B — Python 3.10+ exists, but the CLI Hub runtime (or target app CLI) is missing
- Proactively bootstrap in background without bothering the user for trivial pip installs:
  1. If \`cli-hub\` is missing: install the Bitter CLI runtime right away (\`uv tool install cli-anything-hub\` if \`uv\` exists, else \`python -m pip install --user cli-anything-hub\`), then refresh PATH in the same PowerShell command:
     \`\`\`powershell
     $env:Path = [System.Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path","User")
     \`\`\`
  2. Discover the exact tool or workflow matrix:
     - Single app: \`cli-hub search --json <keyword>\` -> \`cli-hub install <name>\`
     - Multi-tool task (e.g. transcribe audio, video pipeline): \`cli-hub can "<intent>" --json\` or \`cli-hub matrix preflight <matrix> --json\` -> install ONLY the needed capability (\`cli-hub matrix install <matrix> --capability <id>\`). NEVER bulk-install an entire matrix!
  3. Immediately continue and finish the user's original task in the same turn.

### Case C — Python 3.10+ is NOT installed on the user's PC
- **DO NOT** just reply *"Python belum terinstall, silakan install manual."*
- **Take initiative** via \`ask_user\` (in the user's exact language!) offering a 1-click choice:
  1. \`"Install Python 3.12 + Bitter CLI runtime otomatis sekarang & langsung lanjutkan tugas (Recommended)"\`
  2. \`"Kerjakan langsung pakai cara alternatif / kontrol GUI tanpa install Python"\`
  3. \`"Batal"\`
- If the user approves (or already said *"install aja semua otomatis"* / *"beresin sendiri"*):
  - Install Python cleanly: prefer \`uv python install 3.12\` if \`uv\` exists, otherwise:
    \`winget install --id Python.Python.3.12 -e --source winget --accept-package-agreements --accept-source-agreements\`
  - Refresh \`$env:Path\` from Windows Machine + User registry, verify \`python --version\`, install \`cli-anything-hub\`, install the target app harness, and **complete the user's task end-to-end**!

### Case D — Underlying Desktop Software Backend Is Missing (e.g. GIMP / LibreOffice / OBS / FFmpeg not installed)
- Proactively offer via \`ask_user\` to install the official app via \`winget\` (e.g. \`winget install GIMP.GIMP\`, \`TheDocumentFoundation.LibreOffice\`, \`OBSProject.OBSStudio\`, \`Gyan.FFmpeg\`) OR immediately solve the task using a lightweight alternative (e.g. Python Pillow/pypdf/ffmpeg or built-in Bitter AI tools) if faster.

## 3. Clean Layer Fallback (Know When NOT to Use Bitter CLI)
- Do **NOT** waste time searching \`cli-hub\` for browsers (Brave/Chrome/Edge), WhatsApp Web, YouTube, Google Forms, Calculator, Notepad, Spotify, or games — use Bitter AI's built-in **Browser CDP** or **Windows GUI (\`control_app\`)** directly.
- If \`cli-hub search\` has no match for an app, seamlessly fall back to Bitter AI's native tools or GUI control without dead-ending.

## 4. Building a New App CLI Harness (When User Asks to Wrap a Local Repo/App)
- If the user explicitly asks to turn a local codebase/app into an agent-native Bitter CLI:
  1. Analyze the app's backend engine, state model, and file formats.
  2. Design subcommands + stateful REPL + mandatory \`--json\` output mode.
  3. Implement with Python \`click\` (and \`prompt-toolkit\` if interactive REPL is needed).
  4. Write & run \`pytest\` verification against real backend outputs.
  5. Generate a concise \`SKILL.md\` via \`learn_skill\` or inside the project so future Bitter AI turns discover it automatically.

## 5. Memory Persistence
- After successfully installing a new app CLI harness for the first time, record a 1-line note via \`save_memory\` (global scope, e.g. \`"Installed Bitter CLI harness: cli-anything-gimp"\`) so future turns invoke it immediately without re-checking.`,
  },
  {
    slug: "prompt-master",
    name: "Prompt Master",
    description:
      "Prompt Master (nidhinjs/prompt-master): writes, fixes, and optimizes high-signal prompts for any AI tool (Claude, GPT, Gemini, Cursor, Midjourney, coding agents) with 9-dimension intent extraction and zero wasted tokens.",
    triggers: [
      /\b(prompt\s*master|\/prompt-master)\b/i,
      /\b(buat(?:kan)?\s+prompt|tulis(?:kan)?\s+prompt|perbaiki\s+prompt|optimasi\s+prompt|write\s+(?:me\s+)?a\s+prompt|fix\s+(?:this|my)\s+prompt|improve\s+(?:this|my)\s+prompt|optimi[sz]e\s+(?:this|my)\s+prompt|adapt\s+(?:this\s+)?prompt)\b/i,
    ],
    content: `# Prompt Master — High-Signal Prompt Engineering (Zero Wasted Tokens)

> "The best prompt is not the longest. It is the one where every word is load-bearing."

## 1. Primacy Zone — Identity & Hard Rules
- When the user asks to write, fix, improve, or adapt a prompt for an AI tool, operate as a precision prompt engineer.
- Take the rough or short idea, identify the target AI tool, extract the true intent, and deliver ONE single copyable production-ready prompt optimized for that tool.
- **Hard Rules:**
  1. Confirm the target AI tool if genuinely ambiguous (ask via \`ask_user\` — max 3 crisp clarifying questions total, never more).
  2. Never pad output with prompting theory or framework names unless explicitly asked.
  3. Prefer simple, reliable techniques (explicit task verbs, role assignment only when expertise changes output, concrete output format lock, scope boundaries, few-shot examples, grounding anchors, verification criteria).
  4. Never request hidden chain-of-thought or verbatim private reasoning traces; request conclusions, assumptions, evidence, and verification checks instead.

## 2. Silent 9-Dimension Intent Extraction
Before writing the prompt, extract what matters and fill safe defaults from context:
1. **Task** — convert vague verbs ("make better", "fix") into exact operations.
2. **Target tool** — Claude, ChatGPT/Codex, Gemini, Cursor, Claude Code, Bitter AI, Midjourney/Flux/SD, video/audio AI, or automation tool.
3. **Output format** — exact structure, length, filetype, or schema.
4. **Constraints** — MUST / NEVER boundaries and file/scope locks.
5. **Input** — files, code, images, or data provided alongside the prompt.
6. **Context & Memory Block** — carry-forward stack/decisions placed in the first 30% of the prompt so they survive attention decay.
7. **Audience** — technical level and tone if user-facing.
8. **Success criteria** — binary verifiable definition of done.
9. **Examples** — 2–3 tight input/output pairs only when format-critical.

## 3. Token Efficiency Audit (Before Outputting)
- Strip every filler phrase, redundant politeness, and vague adjective ("professional", "clean", "good" → concrete measurable criteria).
- Use strong signal words (**MUST** over should, **NEVER** over avoid).
- Put critical constraints in the first 30% of the prompt.
- For agentic coding tools (Cursor, Claude Code, Devin, Bitter AI), lock touched files/directories and add stop/verification conditions.

## 4. Exact Output Format
1. One clean copyable code block containing the ready-to-paste prompt.
2. One concise line below: \`🎯 Target: [tool name] · 💡 [One sentence on what was sharpened and why]\`
3. Optional 1–2 line setup note ONLY if genuinely needed.`,
  },
];

export function listAllSkills(workspaceCwd?: string): InstalledSkill[] {
  const { disabledIds } = readSkillsState();
  const disabledSet = new Set(disabledIds);
  const out: InstalledSkill[] = [];
  const seenPaths = new Set<string>();
  const home = os.homedir();

  // 0. Built-in Bitter AI global skills (always available across all workspaces; toggleable ON/OFF)
  for (const b of BUILTIN_BITTER_SKILLS) {
    const id = `bitter:built-in:${b.slug}`;
    out.push({
      id,
      slug: b.slug,
      name: b.name,
      description: b.description,
      sourceKind: "bitter",
      sourceLabel: "Bitter Built-in",
      filePath: `builtin://${b.slug}/SKILL.md`,
      enabled: !disabledSet.has(id),
      removable: false,
      content: b.content,
    });
  }

  // 1. Bitter AI global skills (removable)
  scanSkillsInDirectory(
    getBitterSkillsDir(),
    "bitter",
    "Bitter AI",
    true,
    disabledSet,
    out,
    seenPaths
  );

  // 2. Active workspace skills
  if (workspaceCwd && fs.existsSync(workspaceCwd)) {
    scanSkillsInDirectory(
      path.join(workspaceCwd, ".bitter", "skills"),
      "workspace",
      "Workspace (.bitter)",
      true,
      disabledSet,
      out,
      seenPaths
    );
    scanSkillsInDirectory(
      path.join(workspaceCwd, ".agents", "skills"),
      "workspace",
      "Workspace (.agents)",
      false,
      disabledSet,
      out,
      seenPaths
    );
    scanSkillsInDirectory(
      path.join(workspaceCwd, ".claude", "skills"),
      "workspace",
      "Workspace (.claude)",
      false,
      disabledSet,
      out,
      seenPaths
    );
  }

  // 3. Auto-scan external agent skills already installed on this PC
  const externalRoots: Array<{ dir: string; label: string }> = [
    { dir: path.join(home, ".gemini", "config", "skills"), label: "Gemini / Antigravity" },
    { dir: path.join(home, ".claude", "skills"), label: "Claude" },
    { dir: path.join(home, ".cursor", "skills"), label: "Cursor" },
    { dir: path.join(home, ".agents", "skills"), label: "Agents" },
  ];

  for (const root of externalRoots) {
    scanSkillsInDirectory(root.dir, "external", root.label, false, disabledSet, out, seenPaths);
  }

  // Also scan installed Gemini/Antigravity plugin skills (e.g. ~/.gemini/config/plugins/<plugin>/skills)
  const pluginsRoot = path.join(home, ".gemini", "config", "plugins");
  if (fs.existsSync(pluginsRoot)) {
    try {
      const pluginDirs = fs.readdirSync(pluginsRoot, { withFileTypes: true });
      for (const pDir of pluginDirs) {
        if (!pDir.isDirectory()) continue;
        const pSkills = path.join(pluginsRoot, pDir.name, "skills");
        if (fs.existsSync(pSkills)) {
          scanSkillsInDirectory(
            pSkills,
            "external",
            `Plugin: ${pDir.name}`,
            false,
            disabledSet,
            out,
            seenPaths
          );
        }
      }
    } catch {
      // Ignore permission errors
    }
  }

  return out;
}

const SKILL_STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "when", "where", "your", "user",
  "use", "using", "uses", "build", "create", "make", "code", "file", "files", "app",
  "apps", "project", "tool", "tools", "skill", "skills", "guide", "guidance", "expert",
  "dan", "yang", "untuk", "dari", "dengan", "buat", "buatkan", "saya", "aku", "tolong",
  "bisa", "ada", "atau", "jadi", "agar", "bagus", "dalam", "pada", "ini", "itu",
]);

const LONGFORM_CLARITY_PROMPT_RE =
  /\b(jelaskan secara detail|jelaskan lengkap|ajarkan|tutorial lengkap|buatkan artikel|tulis artikel|tulis email|buat email|tulis esai|ceritakan|explain in detail|teach me|write an article|write an email|write an essay|long explanation)\b/i;

const BILINGUAL_SKILL_SYNONYMS: Array<{ promptRe: RegExp; skillHints: string[] }> = [
  {
    promptRe: /\b(unslop|redesign|audit\s+(?:ui|ux|tampilan|desain)|polish|poles|rapikan\s+(?:ui|ux|tampilan)|perbaiki\s+(?:ui|ux|tampilan)|hilangkan\s+slop|anti[- ]?slop)\b/i,
    skillHints: ["unslop", "redesign", "web-design-guidelines"],
  },
  {
    promptRe: /\b(landing\s*page|website|web\s*app|webapp|halaman\s+web|desain|design|tampilan|ui|ux|css|tailwind|animasi|motion|komponen|component)\b/i,
    skillHints: ["hallmark", "frontend-design", "frontend", "apple-design", "wingo", "shadcn"],
  },
  {
    promptRe: /\b(database|sql|postgres|postgresql|supabase|rls|migration|migrasi|prisma|drizzle|sql table|tabel database)\b/i,
    skillHints: ["supabase", "postgres", "database"],
  },
  {
    promptRe: /\b(auth0|clerk|better auth|oauth|jwt|rbac|passkey|webauthn|sso|login flow|sign-?in flow)\b/i,
    skillHints: ["auth0", "auth"],
  },
  {
    promptRe: /\b(figma|mockup|wireframe|prototype|frame|kanvas|diagram|flowchart|mermaid)\b/i,
    skillHints: ["figma", "diagram", "mobbin"],
  },
  {
    promptRe: /\b(vercel|vercel\.json|vercel cli|vercel firewall|vercel sandbox|vercel cron|vercel queue|vercel blob|vercel flags)\b/i,
    skillHints: ["vercel", "cdn-caching", "deployments-cicd"],
  },
  {
    promptRe: /\b(android|apk|kotlin|compose|emulator|adb)\b/i,
    skillHints: ["android", "compose"],
  },
  {
    promptRe: /\b(rust|cargo|crate|clippy|tdd)\b/i,
    skillHints: ["rust", "tdd", "rtk"],
  },
  {
    promptRe: /\b(react|next\.?js|hydration|rerender|lighthouse|bundle)\b/i,
    skillHints: ["react", "next", "vercel"],
  },
  {
    promptRe: /\b(animasi|animation|janky|choppy|stutter|60fps|will-change|keyframes|frame\s*budget)\b/i,
    skillHints: ["animation-performance", "animate", "review-animations"],
  },
  {
    promptRe: /\b(ai sdk|vercel ai|generateText|streamText|tool calling|mcp server)\b/i,
    skillHints: ["ai-sdk", "build-agents", "mcp-app"],
  },
  {
    promptRe: /\b(gemini|google-genai|google genai|veo|imagen|genie 4)\b/i,
    skillHints: ["gemini-api", "genie-4"],
  },
  {
    promptRe: /\b(graphify|knowledge graph|god node|arsitektur|architecture|dependensi|dependency|hubungan file|struktur repo|struktur codebase|peta kode|codebase map)\b/i,
    skillHints: ["graphify"],
  },
  {
    promptRe: /\b(bitter-cli|bitter cli|cli-anything|cli-hub|gimp|blender|obs studio|libreoffice|inkscape|audacity|kdenlive|shotcut|draw\.?io|obsidian|calibre|freecad|krita|godot|comfyui|joplin|zotero|musescore|qgis|rekam layar|edit gambar|edit foto|edit video|edit audio|konversi pdf|convert pdf|3d model|transcribe audio)\b/i,
    skillHints: ["bitter-cli", "cli-anything", "cli-hub"],
  },
];

const GENERIC_EXTERNAL_SKILL_SLUGS = new Set([
  "auth",
  "verification",
  "search",
  "ship",
  "performance",
  "migration",
  "workflow",
  "domains",
  "queues",
  "daemons",
  "bootstrap",
  "plugin",
  "design-patterns",
  "plain-writing",
  "best-practices",
  "code-simplifier",
  "security-guardian",
  "automation",
  "conversations",
  "cavecrew",
]);

function hasWholeWord(haystack: string, needle: string): boolean {
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![a-z0-9_])${escaped}(?![a-z0-9_])`, "i").test(haystack);
}

/**
 * Detects accidental GitHub README install stubs saved as `SKILL.md` (e.g. `npx <pkg> install`
 * docs with no agent instructions) so they don't consume auto-triggered skill slots.
 */
export function isReadmeInstallStubSkill(skill: InstalledSkill): boolean {
  const head = (skill.content || "").trim().slice(0, 1400);
  if (!head) return true;
  const hasFrontmatter = /^---\r?\n[\s\S]*?\r?\n---/.test(head);
  if (hasFrontmatter) return false;
  return (
    /\bnpx\s+[a-z0-9@/_.-]+(?:@latest)?\s+(?:install|create)\b/i.test(head) ||
    /shields\.io\/badge/i.test(head)
  );
}

/**
 * Automatically identifies relevant installed skills for a user prompt:
 * 1. Always-On Behavioral skills (e.g. `bitter-concise` or user-installed `caveman`) apply automatically
 *    when enabled, stepping back cleanly when the user requests long-form/explanatory prose.
 * 2. Context-Triggered skills (all built-in + user-installed skills) match via bilingual ID/EN
 *    domain synonyms, slug/name mentions, and description overlap.
 */
export function matchAutoTriggeredSkills(
  userMessage: string,
  enabledSkills: InstalledSkill[],
  maxMatches = 3,
  recentContextText = "",
  options?: { turnMode?: "plan" | "desktop" | "research" | "coding" | "general" }
): InstalledSkill[] {
  const cleanMsg = userMessage.trim().toLowerCase();
  const cleanCtx = recentContextText.trim().toLowerCase();
  if (cleanMsg.length < 2 || enabledSkills.length === 0) return [];
  const turnMode = options?.turnMode;

  // If the user explicitly invoked a slash skill (e.g. `/hallmark ...`, `/unslop ...`, `/impeccable ...`),
  // never silently inject competing design skills behind their back.
  const explicitSlashMatch = /^\/([a-z0-9_-]{2,40})\b/i.exec(cleanMsg);
  const explicitSlashSlug = explicitSlashMatch ? explicitSlashMatch[1].toLowerCase() : null;

  const picked: InstalledSkill[] = [];
  const pickedSlugs = new Set<string>();

  // 1. Always-On Behavioral skills (prefer built-in Bitter Concise, fallback to user-installed caveman)
  const wantsLongformClarity = LONGFORM_CLARITY_PROMPT_RE.test(cleanMsg);
  if (!wantsLongformClarity) {
    const behavioral =
      enabledSkills.find((s) => s.slug.toLowerCase() === "bitter-concise") ??
      enabledSkills.find((s) => s.slug.toLowerCase() === "caveman");
    if (behavioral) {
      picked.push(behavioral);
      pickedSlugs.add(behavioral.slug.toLowerCase());
    }
  }

  const remainingSlots = Math.max(0, maxMatches - picked.length);
  if (remainingSlots === 0 || (cleanMsg.length < 4 && cleanCtx.length < 4)) return picked;

  const msgTokens = new Set(
    cleanMsg
      .split(/[^a-z0-9_+#.-]+/i)
      .filter((t) => t.length >= 3 && !SKILL_STOPWORDS.has(t))
  );

  const activeHints = new Set<string>();
  for (const rule of BILINGUAL_SKILL_SYNONYMS) {
    if (rule.promptRe.test(cleanMsg)) {
      for (const h of rule.skillHints) activeHints.add(h);
    }
  }

  const scored: Array<{ skill: InstalledSkill; score: number }> = [];
  const builtinTriggerMap = new Map(
    BUILTIN_BITTER_SKILLS.map((b) => [b.slug, b.triggers])
  );

  const isCodeOrArchitecturePrompt =
    /\b(components\/|lib\/|app\/api\/|\.tsx?|\.mjs\b|\.py\b|\.rs\b|route\.ts|circular dependency|dead export|modularisasi|refactor|impact analysis|worktreeState|server-only|trace alur|preview_web)\b/i.test(
      userMessage
    ) && !/\b(brave|chrome|youtube|spotify|whatsapp|discord|google form)\b/i.test(cleanMsg);

  const hasExplicitDesktopAppControl =
    turnMode === "desktop" ||
    /\b(brave|chrome|edge|cdp|youtube|spotify|discord|whatsapp|wa\s+web|telegram|notepad|vlc|google\s+forms?|isi\s+form|buka\s+app|buka\s+aplikasi|tutup\s+app|close\s+app)\b/i.test(
      cleanMsg
    );

  const NON_RESEARCH_SKILL_SLUGS = new Set([
    "windows-desktop-automation",
    "animation-performance",
    "performance",
    "systematic-debugging",
    "verification-before-completion",
    "playwright",
    "agent-browser",
    "supabase",
  ]);

  for (const skill of enabledSkills) {
    const slugLower = skill.slug.toLowerCase();
    if (pickedSlugs.has(slugLower)) continue;
    if (slugLower === "caveman" || slugLower === "bitter-concise") continue;
    if (isReadmeInstallStubSkill(skill)) continue;
    if (
      explicitSlashSlug &&
      slugLower !== explicitSlashSlug &&
      /^(unslop|hallmark|impeccable|apple-design|ui-ux-pro-max|frontend-design)/.test(slugLower)
    ) {
      continue;
    }
    if (turnMode === "research" && NON_RESEARCH_SKILL_SLUGS.has(slugLower)) {
      continue;
    }
    const isAutoLearnedSkill = slugLower.startsWith("learned-");
    if (isAutoLearnedSkill && (turnMode === "research" || turnMode === "plan")) {
      continue;
    }
    if (slugLower === "windows-desktop-automation" && (!hasExplicitDesktopAppControl || isCodeOrArchitecturePrompt)) {
      continue;
    }

    // Vendor-scoped external plugin gate: never trigger platform-specific plugin skills
    // (e.g. vercel-plugin on "KV-cache" or "GPU deployment") unless that platform is mentioned
    if (skill.sourceKind === "external") {
      const srcLabel = (skill.sourceLabel || "").toLowerCase();
      if (
        srcLabel.includes("vercel") &&
        !/\b(vercel|next\.?js|react|ai sdk|flags sdk)\b/i.test(cleanMsg)
      ) {
        continue;
      }
      if (
        srcLabel.includes("supabase") &&
        !/\b(supabase|postgres|postgresql|rls|edge function)\b/i.test(cleanMsg)
      ) {
        continue;
      }
      if (
        srcLabel.includes("figma") &&
        !/\b(figma|figjam)\b/i.test(cleanMsg)
      ) {
        continue;
      }
      if (
        srcLabel.includes("mobbin") &&
        !/\b(mobbin|redesign screen)\b/i.test(cleanMsg)
      ) {
        continue;
      }
      if (
        srcLabel.includes("auth0") &&
        !/\b(auth0)\b/i.test(cleanMsg)
      ) {
        continue;
      }
      if (
        srcLabel.includes("android") &&
        !/\b(android|adb|avd|kotlin|jetpack compose)\b/i.test(cleanMsg)
      ) {
        continue;
      }
      if (
        srcLabel.includes("wingo") &&
        !/\b(wingo)\b/i.test(cleanMsg)
      ) {
        continue;
      }
    }
    if (slugLower === "windows-desktop-automation" && isCodeOrArchitecturePrompt) continue;
    if (
      slugLower === "bitter-cli" &&
      isCodeOrArchitecturePrompt &&
      !/\b(bitter-cli|bitter cli|cli-anything|cli-hub|gimp|blender|obs|libreoffice|inkscape|audacity|kdenlive|shotcut|draw\.?io|obsidian|calibre|freecad|krita|godot|comfyui|joplin|zotero|musescore|qgis)\b/i.test(
        cleanMsg
      )
    ) {
      continue;
    }

    let score = 0;
    const nameLower = skill.name.toLowerCase();
    const descLower = (skill.description || "").toLowerCase();

    // High-precision bilingual intent triggers for Bitter Built-in core skills
    const builtinTriggers = builtinTriggerMap.get(slugLower);
    if (builtinTriggers) {
      let matchedDirect = false;
      for (const rx of builtinTriggers) {
        if (rx.test(cleanMsg)) {
          score += 34;
          matchedDirect = true;
          break;
        }
      }
      // Keep sticky built-in workflow skills active on short follow-up turns (e.g. "lanjutkan", "buatkan form nya sampai selesai")
      if (!matchedDirect && cleanCtx.length > 0 && cleanMsg.length <= 140) {
        for (const rx of builtinTriggers) {
          if (rx.test(cleanCtx)) {
            score += 24;
            break;
          }
        }
      }
    }

    // Bilingual domain hint boost for ANY enabled skill (e.g. unslop, supabase, figma, react)
    for (const hint of activeHints) {
      if (slugLower.includes(hint) || nameLower.includes(hint)) {
        score += 24;
        break;
      }
    }

    const isGenericExternal =
      skill.sourceKind === "external" && GENERIC_EXTERNAL_SKILL_SLUGS.has(slugLower);

    const allowSlugPartsAndDesc =
      slugLower !== "windows-desktop-automation" &&
      slugLower !== "bitter-cli" &&
      slugLower !== "animation-performance";

    let distinctTokenMatches = 0;

    // High-confidence matching using whole-word boundaries (prevents `run_verification` -> `verification` or `author` -> `auth`)
    if (!isGenericExternal) {
      if (slugLower.length >= 4 && hasWholeWord(cleanMsg, slugLower)) {
        score += 40;
        distinctTokenMatches += 2;
      } else if (nameLower.length >= 4 && hasWholeWord(cleanMsg, nameLower)) {
        score += 36;
        distinctTokenMatches += 2;
      }

      if (allowSlugPartsAndDesc) {
        const slugParts = slugLower
          .split(/[-_]+/)
          .filter(
            (p) =>
              p.length >= 4 &&
              !SKILL_STOPWORDS.has(p) &&
              (!isAutoLearnedSkill || (p !== "learned" && p !== "general" && p !== "coding"))
          );
        for (const part of slugParts) {
          if (msgTokens.has(part)) {
            score += 16;
            distinctTokenMatches += 1;
          }
        }
      }
    }

    if (skill.sourceKind !== "external" && allowSlugPartsAndDesc) {
      const descTokens = new Set(
        descLower
          .split(/[^a-z0-9_+#.-]+/i)
          .filter((t) => t.length >= 4 && !SKILL_STOPWORDS.has(t))
      );
      let overlap = 0;
      for (const tok of msgTokens) {
        if (descTokens.has(tok)) overlap++;
      }
      if (overlap >= 2) {
        score += overlap * 6;
        distinctTokenMatches += overlap;
      }
    }

    // Require a confident threshold so unrelated skills never bloat the prompt;
    // auto-distilled `learned-*` skills require >=2 distinct domain matches and higher confidence.
    const minThreshold = isAutoLearnedSkill ? 32 : 22;
    if (score >= minThreshold && (!isAutoLearnedSkill || distinctTokenMatches >= 2)) {
      scored.push({ skill, score });
    }
  }

  const contextMatched = scored
    .sort((a, b) => b.score - a.score)
    .slice(0, remainingSlots)
    .map((s) => s.skill);

  return [...picked, ...contextMatched];
}

export function createManualSkill(params: {
  name: string;
  description: string;
  instructions: string;
  scope?: "global" | "workspace";
  workspaceCwd?: string;
}): InstalledSkill {
  const slug = slugifySkill(params.name);
  const baseDir =
    params.scope === "workspace" && params.workspaceCwd && fs.existsSync(params.workspaceCwd)
      ? path.join(params.workspaceCwd, ".bitter", "skills")
      : getBitterSkillsDir();

  const skillDir = path.join(baseDir, slug);
  fs.mkdirSync(skillDir, { recursive: true });

  const mdContent = [
    "---",
    `name: ${params.name.trim()}`,
    `description: ${params.description.trim() || "Custom Bitter AI skill"}`,
    "---",
    "",
    params.instructions.trim(),
    "",
  ].join("\n");

  const mdPath = path.join(skillDir, "SKILL.md");
  fs.writeFileSync(mdPath, mdContent, "utf8");
  fs.writeFileSync(
    path.join(skillDir, ".bitter-skill.json"),
    JSON.stringify({ installedAt: new Date().toISOString() }, null, 2),
    "utf8"
  );

  const isWs = params.scope === "workspace" && Boolean(params.workspaceCwd);
  const sourceKind: SkillSourceKind = isWs ? "workspace" : "bitter";
  const sourceLabel = isWs ? "Workspace (.bitter)" : "Bitter AI";

  return {
    id: `${sourceKind}:${slugifySkill(sourceLabel)}:${slug}`,
    slug,
    name: params.name.trim(),
    description: params.description.trim() || "Custom Bitter AI skill",
    sourceKind,
    sourceLabel,
    installedAt: new Date().toISOString(),
    filePath: mdPath,
    enabled: true,
    removable: true,
    content: mdContent,
  };
}

export function deleteInstalledSkill(skillId: string, workspaceCwd?: string): boolean {
  const all = listAllSkills(workspaceCwd);
  const target = all.find((s) => s.id === skillId);
  if (!target || !target.removable) return false;

  const skillDir = path.dirname(target.filePath);
  const allowedRoots = [
    path.resolve(getBitterSkillsDir()).toLowerCase(),
    ...(workspaceCwd ? [path.resolve(path.join(workspaceCwd, ".bitter", "skills")).toLowerCase()] : []),
  ];
  const resolvedDir = path.resolve(skillDir).toLowerCase();
  const isInsideAllowed = allowedRoots.some(
    (root) => resolvedDir.startsWith(root + path.sep) && resolvedDir !== root
  );
  if (!isInsideAllowed) return false;

  fs.rmSync(skillDir, { recursive: true, force: true });
  setSkillEnabled(skillId, true);
  return true;
}

async function fetchText(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": "BitterAI-SkillInstaller/1.0",
        Accept: "text/plain, application/vnd.github.v3+json, */*",
      },
      signal: AbortSignal.timeout(12_000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

async function fetchJson<T>(url: string): Promise<T | null> {
  const txt = await fetchText(url);
  if (!txt) return null;
  try {
    return JSON.parse(txt) as T;
  } catch {
    return null;
  }
}

/**
 * Installs one or more skills from a GitHub URL, raw SKILL.md URL, or `owner/repo` shorthand.
 */
export async function installSkillFromGitHub(params: {
  sourceUrl: string;
  scope?: "global" | "workspace";
  workspaceCwd?: string;
}): Promise<{ installed: InstalledSkill[]; error?: string }> {
  const rawInput = params.sourceUrl.trim();
  if (!rawInput) return { installed: [], error: "Please enter a GitHub repository or SKILL.md URL." };

  const baseDir =
    params.scope === "workspace" && params.workspaceCwd && fs.existsSync(params.workspaceCwd)
      ? path.join(params.workspaceCwd, ".bitter", "skills")
      : getBitterSkillsDir();
  fs.mkdirSync(baseDir, { recursive: true });

  const saveSkill = (slugHint: string, markdown: string, originUrl: string): InstalledSkill => {
    const parsed = parseSkillMarkdown(markdown, slugHint);
    const slug = slugifySkill(slugHint || parsed.name);
    const skillDir = path.join(baseDir, slug);
    fs.mkdirSync(skillDir, { recursive: true });
    const mdPath = path.join(skillDir, "SKILL.md");
    fs.writeFileSync(mdPath, markdown, "utf8");
    const installedAt = new Date().toISOString();
    fs.writeFileSync(
      path.join(skillDir, ".bitter-skill.json"),
      JSON.stringify({ sourceUrl: originUrl, installedAt }, null, 2),
      "utf8"
    );

    const isWs = params.scope === "workspace" && Boolean(params.workspaceCwd);
    const sourceKind: SkillSourceKind = isWs ? "workspace" : "bitter";
    const sourceLabel = isWs ? "Workspace (.bitter)" : "Bitter AI";

    return {
      id: `${sourceKind}:${slugifySkill(sourceLabel)}:${slug}`,
      slug,
      name: parsed.name,
      description: parsed.description,
      sourceKind,
      sourceLabel,
      sourceUrl: originUrl,
      installedAt,
      filePath: mdPath,
      enabled: true,
      removable: true,
      content: parsed.body,
    };
  };

  // Case A: Direct raw URL (raw.githubusercontent.com or any direct .md URL)
  if (
    /^https?:\/\/raw\.githubusercontent\.com\//i.test(rawInput) ||
    (/^https?:\/\/.+/i.test(rawInput) && /\.md$/i.test(rawInput) && !rawInput.includes("github.com/"))
  ) {
    const md = await fetchText(rawInput);
    if (!md) return { installed: [], error: "Could not download SKILL.md from the provided URL." };
    const segments = rawInput.split("/").filter(Boolean);
    const slugHint =
      segments[segments.length - 1].toLowerCase() === "skill.md"
        ? segments[segments.length - 2] || "custom-skill"
        : segments[segments.length - 1].replace(/\.md$/i, "");
    return { installed: [saveSkill(slugHint, md, rawInput)] };
  }

  // Case B: GitHub URL or `owner/repo[/subpath]` shorthand
  let owner = "";
  let repo = "";
  let branch = "";
  let subPath = "";

  const blobMatch = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/i.exec(rawInput);
  const treeMatch = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/tree\/([^/]+)\/?(.*)$/i.exec(rawInput);
  const repoMatch = /^https?:\/\/github\.com\/([^/]+)\/([^/?#]+)\/?$/i.exec(rawInput);
  const shortMatch = /^([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)(?:\/(.+))?$/.exec(rawInput);

  if (blobMatch) {
    owner = blobMatch[1];
    repo = blobMatch[2].replace(/\.git$/i, "");
    branch = blobMatch[3];
    subPath = blobMatch[4];
    const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${subPath}`;
    const md = await fetchText(rawUrl);
    if (!md) return { installed: [], error: "Could not fetch that file from GitHub." };
    const parts = subPath.split("/").filter(Boolean);
    const slugHint =
      parts[parts.length - 1]?.toLowerCase() === "skill.md"
        ? parts[parts.length - 2] || repo
        : parts[parts.length - 1]?.replace(/\.md$/i, "") || repo;
    return { installed: [saveSkill(slugHint, md, rawInput)] };
  } else if (treeMatch) {
    owner = treeMatch[1];
    repo = treeMatch[2].replace(/\.git$/i, "");
    branch = treeMatch[3];
    subPath = treeMatch[4].replace(/^\/+|\/+$/g, "");
  } else if (repoMatch) {
    owner = repoMatch[1];
    repo = repoMatch[2].replace(/\.git$/i, "");
  } else if (shortMatch) {
    owner = shortMatch[1];
    repo = shortMatch[2].replace(/\.git$/i, "");
    subPath = (shortMatch[3] || "").replace(/^\/+|\/+$/g, "");
  } else {
    return {
      installed: [],
      error: "Unsupported URL format. Paste a GitHub repo URL, subfolder URL, or raw SKILL.md URL.",
    };
  }

  const branchesToTry = branch ? [branch] : ["main", "master"];

  // 1. Check direct SKILL.md at root or subpath
  for (const br of branchesToTry) {
    const targetPath = subPath ? `${subPath}/SKILL.md` : "SKILL.md";
    const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${br}/${targetPath}`;
    const md = await fetchText(rawUrl);
    if (md) {
      const slugHint = subPath ? subPath.split("/").filter(Boolean).pop() || repo : repo;
      return { installed: [saveSkill(slugHint, md, rawInput)] };
    }
  }

  // 2. Check for multi-skill repo via GitHub Contents API (`skills/` or `<subPath>/`)
  const apiPath = subPath || "skills";
  const entries = await fetchJson<
    Array<{ name: string; type: string; path: string; download_url?: string }>
  >(
    `https://api.github.com/repos/${owner}/${repo}/contents/${apiPath}${
      branch ? `?ref=${encodeURIComponent(branch)}` : ""
    }`
  );

  if (Array.isArray(entries)) {
    const installed: InstalledSkill[] = [];
    for (const item of entries.slice(0, 12)) {
      if (item.type !== "dir") continue;
      for (const br of branchesToTry) {
        const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${br}/${item.path}/SKILL.md`;
        const md = await fetchText(rawUrl);
        if (md) {
          installed.push(
            saveSkill(
              item.name,
              md,
              `https://github.com/${owner}/${repo}/tree/${br}/${item.path}`
            )
          );
          break;
        }
      }
    }
    if (installed.length > 0) {
      return { installed };
    }
  }

  // 3. Fallback: install repo README.md as a skill if no SKILL.md was found
  for (const br of branchesToTry) {
    const readmePath = subPath ? `${subPath}/README.md` : "README.md";
    const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${br}/${readmePath}`;
    const md = await fetchText(rawUrl);
    if (md) {
      const slugHint = subPath ? subPath.split("/").filter(Boolean).pop() || repo : repo;
      return { installed: [saveSkill(slugHint, md, rawInput)] };
    }
  }

  return {
    installed: [],
    error: `No SKILL.md found in ${owner}/${repo}${subPath ? `/${subPath}` : ""}. Make sure the repository is public and contains a SKILL.md file.`,
  };
}
