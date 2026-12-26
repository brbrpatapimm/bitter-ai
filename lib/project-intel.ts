import "server-only";
import fs from "node:fs";
import path from "node:path";
import { executeLocalShellCommand, resolveLocalPath } from "@/lib/local-fs";
import { readJsonFileSync } from "@/lib/local-fs/json-file";
import { parseVerificationOutput } from "@/lib/chat/turn-outcome/verifier";
import type { VerificationTestCounts } from "@/lib/chat/turn-outcome/types";
import {
  selectImpactVerificationPlan,
  type ImpactVerificationSelection,
} from "@/lib/testing/impact-verification";

export interface WorkspaceStackSummary {
  cwd: string;
  languages: string[];
  frameworks: string[];
  packageManagers: string[];
  scripts: string[];
  ciConfigs: string[];
  containerConfigs: string[];
  hasGit: boolean;
  gitBranch?: string;
  promptBlock: string;
}

export function inspectWorkspaceStack(cwd: string): WorkspaceStackSummary {
  const root = resolveLocalPath(".", cwd);
  const languages = new Set<string>();
  const frameworks = new Set<string>();
  const packageManagers = new Set<string>();
  let scripts: string[] = [];
  const ciConfigs: string[] = [];
  const containerConfigs: string[] = [];
  let hasGit = false;
  let gitBranch: string | undefined;

  if (!fs.existsSync(root)) {
    return {
      cwd: root,
      languages: [],
      frameworks: [],
      packageManagers: [],
      scripts: [],
      ciConfigs: [],
      containerConfigs: [],
      hasGit: false,
      promptBlock: "",
    };
  }

  const exists = (...parts: string[]) => fs.existsSync(path.join(root, ...parts));

  // Git detection & branch (fast direct .git/HEAD read — zero subprocess overhead)
  if (exists(".git", "HEAD")) {
    hasGit = true;
    try {
      const head = fs.readFileSync(path.join(root, ".git", "HEAD"), "utf8").trim();
      if (head.startsWith("ref: refs/heads/")) {
        gitBranch = head.slice("ref: refs/heads/".length);
      } else {
        gitBranch = head.slice(0, 8);
      }
    } catch {
      // Ignore HEAD read error
    }
  }

  // Node / TypeScript / JavaScript
  if (exists("package.json")) {
    languages.add(exists("tsconfig.json") ? "TypeScript" : "JavaScript");
    if (exists("pnpm-lock.yaml")) packageManagers.add("pnpm");
    else if (exists("yarn.lock")) packageManagers.add("yarn");
    else if (exists("bun.lockb") || exists("bun.lock")) packageManagers.add("bun");
    else packageManagers.add("npm");

    try {
      const pkg = readJsonFileSync<{
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        scripts?: Record<string, string>;
      }>(path.join(root, "package.json"));
      const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      if (allDeps.next) frameworks.add("Next.js");
      if (allDeps.react) frameworks.add("React");
      if (allDeps.vue) frameworks.add("Vue");
      if (allDeps.svelte) frameworks.add("Svelte");
      if (allDeps.vite) frameworks.add("Vite");
      if (allDeps.tailwindcss) frameworks.add("Tailwind CSS");
      if (allDeps["@tauri-apps/cli"] || exists("src-tauri", "Cargo.toml")) {
        frameworks.add("Tauri");
        languages.add("Rust");
        packageManagers.add("cargo");
      }
      if (allDeps.electron) frameworks.add("Electron");
      if (allDeps.express) frameworks.add("Express");
      if (allDeps["@supabase/supabase-js"]) frameworks.add("Supabase");
      if (pkg.scripts) {
        // Keep all script names so runProjectVerification never skips test/lint/typecheck/build in repos with >12 scripts
        scripts = Object.keys(pkg.scripts);
      }
    } catch {
      // Ignore invalid package.json
    }
  }

  // Rust
  if (exists("Cargo.toml")) {
    languages.add("Rust");
    packageManagers.add("cargo");
  }

  // Python
  if (exists("pyproject.toml") || exists("requirements.txt") || exists("setup.py")) {
    languages.add("Python");
    if (exists("uv.lock")) packageManagers.add("uv");
    else if (exists("poetry.lock")) packageManagers.add("poetry");
    else packageManagers.add("pip");
  }

  // Go
  if (exists("go.mod")) {
    languages.add("Go");
    packageManagers.add("go");
  }

  // Roblox / Luau
  if (exists("wally.toml") || exists("default.project.json")) {
    languages.add("Luau");
    if (exists("wally.toml")) packageManagers.add("wally");
    if (exists("default.project.json")) frameworks.add("Rojo");
  }

  // CI/CD awareness
  const ghWorkflowsDir = path.join(root, ".github", "workflows");
  if (fs.existsSync(ghWorkflowsDir)) {
    try {
      for (const f of fs.readdirSync(ghWorkflowsDir).slice(0, 8)) {
        ciConfigs.push(`.github/workflows/${f}`);
      }
    } catch {
      // Ignore
    }
  }
  if (exists(".gitlab-ci.yml")) ciConfigs.push(".gitlab-ci.yml");
  if (exists("vercel.json")) ciConfigs.push("vercel.json");

  // Container / Devcontainer awareness
  if (exists("Dockerfile")) containerConfigs.push("Dockerfile");
  if (exists("docker-compose.yml") || exists("docker-compose.yaml")) {
    containerConfigs.push("docker-compose.yml");
  }
  if (exists(".devcontainer", "devcontainer.json")) {
    containerConfigs.push(".devcontainer/devcontainer.json");
  }

  const lines: string[] = [];
  if (languages.size > 0) lines.push(`Languages: ${Array.from(languages).join(", ")}`);
  if (frameworks.size > 0) lines.push(`Frameworks: ${Array.from(frameworks).join(", ")}`);
  if (packageManagers.size > 0) lines.push(`Package managers: ${Array.from(packageManagers).join(", ")}`);
  if (scripts.length > 0) lines.push(`Scripts: ${scripts.join(", ")}`);
  if (hasGit) lines.push(`Git: active repo${gitBranch ? ` (branch: ${gitBranch})` : ""}`);
  if (ciConfigs.length > 0) lines.push(`CI/CD: ${ciConfigs.join(", ")}`);
  if (containerConfigs.length > 0) lines.push(`Containers: ${containerConfigs.join(", ")}`);

  const promptBlock =
    lines.length > 0
      ? ["", "<workspace_stack>", ...lines, "</workspace_stack>"].join("\n")
      : "";

  return {
    cwd: root,
    languages: Array.from(languages),
    frameworks: Array.from(frameworks),
    packageManagers: Array.from(packageManagers),
    scripts,
    ciConfigs,
    containerConfigs,
    hasGit,
    gitBranch,
    promptBlock,
  };
}

const STACK_VERIFIABLE_EXTS: Record<string, Set<string>> = {
  TypeScript: new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"]),
  JavaScript: new Set([".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".json"]),
  Rust: new Set([".rs", ".toml"]),
  Python: new Set([".py", ".pyi"]),
  Go: new Set([".go", ".mod"]),
  StaticWeb: new Set([".html", ".htm", ".js", ".mjs", ".css"]),
};

function isPathInsideDir(filePath: string, dirPath: string): boolean {
  const normFile = path.resolve(filePath).toLowerCase();
  const normDir = path.resolve(dirPath).toLowerCase();
  return normFile === normDir || normFile.startsWith(`${normDir}${path.sep}`);
}

export type ProjectVerificationStatus = "passed" | "failed" | "skipped" | "unavailable";

export interface ProjectVerificationResult {
  status: ProjectVerificationStatus;
  ok: boolean;
  command: string;
  exitCode: number;
  output: string;
  testCounts?: VerificationTestCounts;
  zeroTestsDetected?: boolean;
  allTestsSkipped?: boolean;
  impactSelection?: ImpactVerificationSelection;
}

/**
 * Auto-detects and executes the workspace's typecheck, lint, test, or build command
 * for Bitter AI's autonomous self-correction loop (edit -> check -> fix -> verify).
 * When `options.touchedPaths` is supplied on `kind="auto"`, skips unrelated stacks
 * (e.g. a stray requirements.txt in Downloads when only `.luau` or `README.md` was edited)
 * and uses the shared impact plan to select targeted or expanded tests.
 */
export async function runProjectVerification(
  cwd: string,
  kind: "auto" | "typecheck" | "lint" | "test" | "build" = "auto",
  options?: { touchedPaths?: string[]; publicContractChanged?: boolean; requireImpactTests?: boolean }
): Promise<ProjectVerificationResult> {
  const stack = inspectWorkspaceStack(cwd);
  const root = stack.cwd;
  const pm = stack.packageManagers[0] || "npm";
  const runPrefix = pm === "npm" ? "npm run" : pm;

  const touched = (options?.touchedPaths ?? []).filter((p) => typeof p === "string" && p.trim().length > 0);
  const hasTouchedFilter = kind === "auto" && touched.length > 0;
  const impactSelection =
    touched.length > 0 && (kind === "auto" || kind === "test")
      ? selectImpactVerificationPlan({
          cwd: root,
          changedFiles: touched,
          publicContractChanged: options?.publicContractChanged,
        })
      : undefined;

  if (impactSelection?.missingEvidence && options?.requireImpactTests) {
    return {
      status: "skipped",
      ok: false,
      command: "",
      exitCode: 0,
      output: impactSelection.selectionReason,
      zeroTestsDetected: true,
      impactSelection,
    };
  }
  const touchedMatchingStack = (stackKey: keyof typeof STACK_VERIFIABLE_EXTS): string[] => {
    const exts = STACK_VERIFIABLE_EXTS[stackKey];
    return touched.filter((p) => {
      const resolved = path.isAbsolute(p) ? path.normalize(p) : path.resolve(root, p);
      if (!isPathInsideDir(resolved, root)) return false;
      return exts.has(path.extname(resolved).toLowerCase());
    });
  };

  let cmd = "";
  const hasScript = (name: string) => stack.scripts.includes(name);

  if (
    (stack.languages.includes("TypeScript") || stack.languages.includes("JavaScript")) &&
    (!hasTouchedFilter || touchedMatchingStack("TypeScript").length > 0)
  ) {
    const hasLocalTsc =
      fs.existsSync(path.join(root, "node_modules", ".bin", "tsc")) ||
      fs.existsSync(path.join(root, "node_modules", ".bin", "tsc.cmd"));
    const tscCmd = "npx --no-install tsc --noEmit";

    if (kind === "typecheck") {
      cmd = hasScript("typecheck") ? `${runPrefix} typecheck` : hasLocalTsc ? tscCmd : "";
    } else if (kind === "lint") {
      cmd = hasScript("lint") ? `${runPrefix} lint` : hasLocalTsc ? tscCmd : "";
    } else if (kind === "test") {
      cmd = impactSelection?.command
        ? impactSelection.command
        : hasScript("test")
          ? `${runPrefix} test`
          : hasLocalTsc
            ? tscCmd
            : "";
    } else if (kind === "build") {
      cmd = hasScript("build") ? `${runPrefix} build` : hasLocalTsc ? tscCmd : "";
    } else {
      // auto: fastest high-signal verification chain (impact-targeted tests first when available)
      const checks: string[] = [];
      if (hasLocalTsc && fs.existsSync(path.join(root, "tsconfig.json"))) checks.push(tscCmd);
      if (impactSelection?.command && impactSelection.selectedTests.length > 0) {
        checks.push(impactSelection.command);
      } else if (hasScript("lint")) {
        checks.push(`${runPrefix} lint`);
      } else if (hasScript("test")) {
        checks.push(`${runPrefix} test`);
      }
      cmd = checks.length > 0 ? checks.join("; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; ") : "";
    }
  } else if (
    stack.languages.includes("Rust") &&
    (!hasTouchedFilter || touchedMatchingStack("Rust").length > 0)
  ) {
    cmd = kind === "test" ? "cargo test" : kind === "build" ? "cargo build" : "cargo check";
  } else if (
    stack.languages.includes("Python") &&
    (!hasTouchedFilter || touchedMatchingStack("Python").length > 0)
  ) {
    if (kind === "test") {
      cmd = "pytest";
    } else {
      const pyFiles = hasTouchedFilter
        ? touchedMatchingStack("Python")
            .slice(0, 12)
            .map((p) => `"${(path.isAbsolute(p) ? p : path.resolve(root, p)).replace(/"/g, '\\"')}"`)
        : [];
      // NOTE: `python -m py_compile .` ALWAYS fails on Windows (`PermissionError: '.'`);
      // compile exact touched .py files or use `python -m compileall -q .` for directory checks.
      cmd = pyFiles.length > 0 ? `python -m py_compile ${pyFiles.join(" ")}` : "python -m compileall -q .";
    }
  } else if (
    stack.languages.includes("Go") &&
    (!hasTouchedFilter || touchedMatchingStack("Go").length > 0)
  ) {
    cmd = kind === "build" ? "go build ./..." : "go test ./...";
  } else if (hasTouchedFilter && Object.keys(STACK_VERIFIABLE_EXTS).every((stackKey) => touchedMatchingStack(stackKey).length === 0)) {
    return {
      status: "skipped",
      ok: true,
      command: "",
      exitCode: 0,
      output: "No recognized package manager/test runner needed for touched non-project files.",
    };
  } else if (!hasTouchedFilter || touchedMatchingStack("StaticWeb").length > 0) {
    // Support pure static HTML/CSS/JS workspaces gracefully (syntax check JS + structural check HTML)
    let htmlFiles: string[] = [];
    let jsFiles: string[] = [];
    try {
      const topEntries = fs.readdirSync(root, { withFileTypes: true });
      for (const entry of topEntries) {
        if (!entry.isFile()) continue;
        const lower = entry.name.toLowerCase();
        if (lower.endsWith(".html") || lower.endsWith(".htm")) {
          htmlFiles.push(entry.name);
        } else if (lower.endsWith(".js") || lower.endsWith(".mjs")) {
          jsFiles.push(entry.name);
        }
      }
    } catch {
      htmlFiles = [];
      jsFiles = [];
    }

    if (htmlFiles.length > 0 || jsFiles.length > 0) {
      const checks: string[] = [];
      const errors: string[] = [];

      for (const hf of htmlFiles.slice(0, 12)) {
        try {
          const text = fs.readFileSync(path.join(root, hf), "utf8");
          if (!text.trim()) {
            errors.push(`${hf}: file is empty`);
            continue;
          }
          const openStyles = (text.match(/<style\b/gi) ?? []).length;
          const closeStyles = (text.match(/<\/style>/gi) ?? []).length;
          const openScripts = (text.match(/<script\b/gi) ?? []).length;
          const closeScripts = (text.match(/<\/script>/gi) ?? []).length;
          if (openStyles !== closeStyles) {
            errors.push(`${hf}: unbalanced <style> tags (${openStyles} open vs ${closeStyles} close)`);
          }
          if (openScripts !== closeScripts) {
            errors.push(`${hf}: unbalanced <script> tags (${openScripts} open vs ${closeScripts} close)`);
          }
          checks.push(`${hf} (${text.split(/\r?\n/).length} lines)`);
        } catch (e) {
          errors.push(`${hf}: ${e instanceof Error ? e.message : "read error"}`);
        }
      }

      for (const jf of jsFiles.slice(0, 12)) {
        const syntaxRes = await executeLocalShellCommand(`node --check "${jf}"`, root);
        if (syntaxRes.exitCode !== 0) {
          errors.push(`${jf} syntax error: ${syntaxRes.output.trim().slice(0, 300)}`);
        } else {
          checks.push(`${jf} (node --check ok)`);
        }
      }

      return {
        status: errors.length === 0 ? "passed" : "failed",
        ok: errors.length === 0,
        command: "static-web-verify",
        exitCode: errors.length === 0 ? 0 : 1,
        output:
          errors.length === 0
            ? `Static web workspace verified cleanly: ${checks.join(", ")}. Run preview_web(target='${htmlFiles[0] || "index.html"}') to verify visual layout across desktop & mobile.`
            : `Static web verification found ${errors.length} issue(s):\n- ${errors.join("\n- ")}`,
      };
    }
  }

  if (!cmd) {
    return {
      status: "unavailable",
      ok: false,
      command: "",
      exitCode: 1,
      output: "No recognized package manager/test runner found in active directory. Use run_command with an explicit command.",
    };
  }
  const res = await executeLocalShellCommand(cmd, root);
  const parsed = parseVerificationOutput(cmd, res.output, res.exitCode);
  const status: ProjectVerificationStatus =
    parsed.effectiveStatus === "passed"
      ? "passed"
      : parsed.effectiveStatus === "skipped"
        ? "skipped"
        : "failed";
  const effectiveOutput =
    parsed.zeroTestsDetected || parsed.allTestsSkipped
      ? `${parsed.reason}\n${res.output}`.trim()
      : res.output;
  return {
    status,
    ok: status === "passed",
    command: cmd,
    exitCode: res.exitCode,
    output: effectiveOutput,
    testCounts: parsed.testCounts,
    zeroTestsDetected: parsed.zeroTestsDetected,
    allTestsSkipped: parsed.allTestsSkipped,
    ...(impactSelection ? { impactSelection } : {}),
  };
}

export async function runGitInspect(
  cwd: string,
  mode: "status" | "diff" | "staged" | "log" | "blame",
  target?: string
): Promise<{ ok: boolean; command: string; output: string; exitCode: number }> {
  const safeTarget = (target || "").trim().replace(/[;&|`$<>]/g, "");
  let cmd = "git status --short --branch";
  if (mode === "diff") {
    cmd = safeTarget ? `git diff -- "${safeTarget}"` : "git diff";
  } else if (mode === "staged") {
    cmd = safeTarget ? `git diff --cached -- "${safeTarget}"` : "git diff --cached";
  } else if (mode === "log") {
    cmd = "git log -n 12 --oneline --decorate";
  } else if (mode === "blame") {
    if (!safeTarget) {
      return { ok: false, command: "git blame", output: "Provide target file path for git blame.", exitCode: 1 };
    }
    cmd = `git blame --line-porcelain -L 1,80 -- "${safeTarget}"`;
  }

  const res = await executeLocalShellCommand(cmd, cwd);
  return {
    ok: res.exitCode === 0,
    command: cmd,
    output: res.output,
    exitCode: res.exitCode,
  };
}

export async function runGitAction(
  cwd: string,
  action: "stage" | "unstage" | "commit" | "branch",
  options?: { files?: string[]; message?: string; branchName?: string }
): Promise<{ ok: boolean; command: string; output: string; exitCode: number }> {
  const sanitize = (s: string) => s.replace(/[;&|`$<>"']/g, "").trim();

  let cmd = "";
  if (action === "stage") {
    const files = (options?.files ?? []).map(sanitize).filter(Boolean);
    cmd = files.length > 0 ? `git add -- ${files.map((f) => `"${f}"`).join(" ")}` : "git add -A";
  } else if (action === "unstage") {
    const files = (options?.files ?? []).map(sanitize).filter(Boolean);
    cmd = files.length > 0 ? `git reset HEAD -- ${files.map((f) => `"${f}"`).join(" ")}` : "git reset HEAD";
  } else if (action === "commit") {
    const msg = (options?.message || "").trim().replace(/"/g, "'").replace(/[;&|`$<>]/g, "");
    if (!msg) {
      return { ok: false, command: "git commit", output: "Commit message is required.", exitCode: 1 };
    }
    cmd = `git commit -m "${msg}"`;
  } else if (action === "branch") {
    const name = sanitize(options?.branchName || "");
    if (!name) {
      return { ok: false, command: "git checkout -b", output: "Branch name is required.", exitCode: 1 };
    }
    cmd = `git checkout -b ${name}`;
  }

  const res = await executeLocalShellCommand(cmd, cwd);
  return {
    ok: res.exitCode === 0,
    command: cmd,
    output: res.output,
    exitCode: res.exitCode,
  };
}
