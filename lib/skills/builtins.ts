import "server-only";
import type { BuiltinSkillDef } from "./types";

export const BUILTIN_BITTER_SKILLS: BuiltinSkillDef[] = [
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
