import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildEpisodicMemoryPromptBlock,
  closeMemoryIndexDb,
  correctEpisodicMemory,
  normalizeMemoryTopicKey,
  recallRelevantMemories,
  upsertEpisodicMemory,
} from "@/lib/memory-index";

type ScenarioKind =
  | "fact_recall"
  | "preference_recall"
  | "correction_supersede"
  | "scope_isolation"
  | "distractor_reject"
  | "bilingual_fts"
  | "expiry_reject";

interface MemoryScenario {
  id: string;
  kind: ScenarioKind;
  description: string;
  session1Scope: string;
  session1Writes: Array<{
    scope: string;
    category: "preference" | "fact" | "pitfall" | "workflow" | "decision" | "episode";
    topicKey: string;
    title: string;
    content: string;
    confidence?: number;
    ttlMs?: number | null;
    memoryKind?: "preference" | "fact" | "hypothesis";
    sourceKind?: "user_confirmed" | "inferred" | "code_verified";
    supersedeWith?: { title: string; content: string; topicKey?: string };
    offsetMs?: number;
  }>;
  session2Scope: string;
  session2Query: string;
  expectedMatchToken?: string;
  forbiddenMatchToken?: string;
}

const REPO_A = "ws:repo-alpha-1111";
const REPO_B = "ws:repo-beta-2222";

const SCENARIOS: MemoryScenario[] = [
  // --- 1..6: Direct Fact Recall (same repo) ---
  {
    id: "M01",
    kind: "fact_recall",
    description: "Remember test runner command for repo alpha",
    session1Scope: REPO_A,
    session1Writes: [
      {
        scope: REPO_A,
        category: "fact",
        topicKey: "test-runner",
        title: "Use node --test runner",
        content: "In repo-alpha run unit tests with pnpm test which executes node --test.",
        sourceKind: "user_confirmed",
      },
    ],
    session2Scope: REPO_A,
    session2Query: "How should I run unit tests in repo-alpha?",
    expectedMatchToken: "node --test",
  },
  {
    id: "M02",
    kind: "fact_recall",
    description: "Remember database engine choice",
    session1Scope: REPO_A,
    session1Writes: [
      {
        scope: REPO_A,
        category: "decision",
        topicKey: "database-engine",
        title: "Database uses SQLite WAL",
        content: "Billing ledger stores state in local SQLite with WAL journal_mode enabled.",
        sourceKind: "code_verified",
      },
    ],
    session2Scope: REPO_A,
    session2Query: "Which database does the billing ledger use?",
    expectedMatchToken: "SQLite WAL",
  },
  {
    id: "M03",
    kind: "fact_recall",
    description: "Remember auth token header convention",
    session1Scope: REPO_A,
    session1Writes: [
      {
        scope: REPO_A,
        category: "fact",
        topicKey: "auth-header",
        title: "Gateway auth header",
        content: "Internal gateway expects X-Bitter-Token Bearer header on loopback port 3001.",
        sourceKind: "user_confirmed",
      },
    ],
    session2Scope: REPO_A,
    session2Query: "What auth header does the internal gateway expect?",
    expectedMatchToken: "X-Bitter-Token",
  },
  {
    id: "M04",
    kind: "fact_recall",
    description: "Remember migration script path",
    session1Scope: REPO_A,
    session1Writes: [
      {
        scope: REPO_A,
        category: "workflow",
        topicKey: "schema-migration",
        title: "Schema migration command",
        content: "Run drizzle-kit push after editing db/schema.ts for migration updates.",
        sourceKind: "code_verified",
      },
    ],
    session2Scope: REPO_A,
    session2Query: "How do I apply schema migration updates after editing db/schema.ts?",
    expectedMatchToken: "drizzle-kit push",
  },
  {
    id: "M05",
    kind: "fact_recall",
    description: "Remember CI bundler artifact path",
    session1Scope: REPO_A,
    session1Writes: [
      {
        scope: REPO_A,
        category: "fact",
        topicKey: "nsis-artifact",
        title: "NSIS installer output path",
        content: "Windows NSIS setup executable is written to src-tauri/target/release/bundle/nsis.",
        sourceKind: "code_verified",
      },
    ],
    session2Scope: REPO_A,
    session2Query: "Where is the Windows NSIS installer output written?",
    expectedMatchToken: "bundle/nsis",
  },
  {
    id: "M06",
    kind: "fact_recall",
    description: "Remember staging port configuration",
    session1Scope: REPO_A,
    session1Writes: [
      {
        scope: REPO_A,
        category: "fact",
        topicKey: "staging-port",
        title: "Staging preview port",
        content: "Local staging preview server binds to port 4173 with strict CSP enabled.",
        sourceKind: "user_confirmed",
      },
    ],
    session2Scope: REPO_A,
    session2Query: "Which port does the local staging preview server bind to?",
    expectedMatchToken: "4173",
  },

  // --- 7..12: User Preferences (global & repo) ---
  {
    id: "M07",
    kind: "preference_recall",
    description: "Global concise English commit preference",
    session1Scope: "global",
    session1Writes: [
      {
        scope: "global",
        category: "preference",
        topicKey: "commit-language",
        title: "Short English commit messages",
        content: "Always write concise conventional commit messages in English.",
        sourceKind: "user_confirmed",
      },
    ],
    session2Scope: REPO_B,
    session2Query: "What commit message style should I use for this PR?",
    expectedMatchToken: "conventional commit",
  },
  {
    id: "M08",
    kind: "preference_recall",
    description: "Global preference for pnpm over npm",
    session1Scope: "global",
    session1Writes: [
      {
        scope: "global",
        category: "preference",
        topicKey: "package-manager",
        title: "Prefer pnpm package manager",
        content: "Prefer pnpm instead of npm when installing JavaScript dependencies.",
        sourceKind: "user_confirmed",
      },
    ],
    session2Scope: REPO_B,
    session2Query: "Which package manager should I use for dependencies?",
    expectedMatchToken: "pnpm",
  },
  {
    id: "M09",
    kind: "preference_recall",
    description: "Global preference for UTF-8 without BOM",
    session1Scope: "global",
    session1Writes: [
      {
        scope: "global",
        category: "pitfall",
        topicKey: "powershell-bom",
        title: "Avoid PowerShell UTF-8 BOM",
        content: "Never write JSON via Set-Content -Encoding UTF8 in PowerShell 5.1; use UTF8Encoding($false).",
        sourceKind: "user_confirmed",
      },
    ],
    session2Scope: REPO_B,
    session2Query: "Write this JSON config from PowerShell without encoding issues",
    expectedMatchToken: "UTF8Encoding($false)",
  },
  {
    id: "M10",
    kind: "preference_recall",
    description: "Repo-specific strict Zod validation rule",
    session1Scope: REPO_A,
    session1Writes: [
      {
        scope: REPO_A,
        category: "preference",
        topicKey: "api-validation",
        title: "Validate routes with Zod",
        content: "Every API route handler must validate UUID and numeric bounds with Zod and return 400 on invalid input.",
        sourceKind: "user_confirmed",
      },
    ],
    session2Scope: REPO_A,
    session2Query: "Add a new API route handler with input validation",
    expectedMatchToken: "Zod",
  },
  {
    id: "M11",
    kind: "preference_recall",
    description: "Global preference for surgical edits over rewrites",
    session1Scope: "global",
    session1Writes: [
      {
        scope: "global",
        category: "preference",
        topicKey: "edit-style",
        title: "Prefer surgical edits",
        content: "Always apply targeted edit_file patches instead of rewriting entire large files.",
        sourceKind: "user_confirmed",
      },
    ],
    session2Scope: REPO_A,
    session2Query: "How should I edit this 400-line TypeScript file?",
    expectedMatchToken: "edit_file",
  },
  {
    id: "M12",
    kind: "preference_recall",
    description: "Repo-specific Indonesian explanation preference",
    session1Scope: REPO_A,
    session1Writes: [
      {
        scope: REPO_A,
        category: "preference",
        topicKey: "reply-language",
        title: "Concise Indonesian replies",
        content: "Keep user-facing status replies concise in Indonesian while keeping code and errors in English.",
        sourceKind: "user_confirmed",
      },
    ],
    session2Scope: REPO_A,
    session2Query: "How should I format my status replies to the user?",
    expectedMatchToken: "Indonesian",
  },

  // --- 13..18: Corrections & Superseding Contradictions ---
  {
    id: "M13",
    kind: "correction_supersede",
    description: "Supersede old Jest rule with Vitest",
    session1Scope: REPO_A,
    session1Writes: [
      {
        scope: REPO_A,
        category: "decision",
        topicKey: "unit-test-framework",
        title: "Use Jest for tests",
        content: "Run unit tests with jest-runner --ci for all packages.",
        sourceKind: "user_confirmed",
        supersedeWith: {
          title: "Use Vitest instead of Jest",
          content: "Correction: always run unit tests with vitest run, no longer Jest.",
        },
      },
    ],
    session2Scope: REPO_A,
    session2Query: "Which unit test runner should I run?",
    expectedMatchToken: "vitest run",
    forbiddenMatchToken: "jest-runner",
  },
  {
    id: "M14",
    kind: "correction_supersede",
    description: "Supersede old default port 8080 with 3000",
    session1Scope: REPO_A,
    session1Writes: [
      {
        scope: REPO_A,
        category: "fact",
        topicKey: "dev-server-port",
        title: "Dev server port 8080",
        content: "Local dev server listens on port 8080.",
        sourceKind: "user_confirmed",
        supersedeWith: {
          title: "Dev server port 3000",
          content: "Correction: local dev server listens on port 3000, not 8080.",
        },
      },
    ],
    session2Scope: REPO_A,
    session2Query: "What port does the local dev server listen on?",
    expectedMatchToken: "3000",
    forbiddenMatchToken: "port 8080",
  },
  {
    id: "M15",
    kind: "correction_supersede",
    description: "Supersede CSS-in-JS rule with Tailwind",
    session1Scope: REPO_A,
    session1Writes: [
      {
        scope: REPO_A,
        category: "preference",
        topicKey: "styling-lib",
        title: "Use styled-components",
        content: "Always style React components using styled-components.",
        sourceKind: "user_confirmed",
        supersedeWith: {
          title: "Use Tailwind CSS",
          content: "Correction: style React components with Tailwind utility classes.",
        },
      },
    ],
    session2Scope: REPO_A,
    session2Query: "How should I style new React components?",
    expectedMatchToken: "Tailwind",
    forbiddenMatchToken: "styled-components",
  },
  {
    id: "M16",
    kind: "correction_supersede",
    description: "Supersede axios preference with native fetch",
    session1Scope: "global",
    session1Writes: [
      {
        scope: "global",
        category: "preference",
        topicKey: "http-client",
        title: "Use axios HTTP client",
        content: "Use axios-instance for API requests.",
        sourceKind: "user_confirmed",
        supersedeWith: {
          title: "Use native fetch API",
          content: "Correction: use native fetch API with AbortSignal timeout.",
        },
      },
    ],
    session2Scope: REPO_B,
    session2Query: "Which HTTP client should I use for API requests?",
    expectedMatchToken: "native fetch",
    forbiddenMatchToken: "axios-instance",
  },
  {
    id: "M17",
    kind: "correction_supersede",
    description: "Supersede old branch naming rule",
    session1Scope: REPO_A,
    session1Writes: [
      {
        scope: REPO_A,
        category: "workflow",
        topicKey: "branch-prefix",
        title: "Use legacy prefix hot/",
        content: "Name bugfix branches hot/issue-123.",
        sourceKind: "user_confirmed",
        supersedeWith: {
          title: "Use fix/ branch prefix",
          content: "Correction: name bugfix branches fix/<slug> and target main.",
        },
      },
    ],
    session2Scope: REPO_A,
    session2Query: "How should I name bugfix branches?",
    expectedMatchToken: "fix/<slug>",
    forbiddenMatchToken: "hot/issue-123",
  },
  {
    id: "M18",
    kind: "correction_supersede",
    description: "Supersede old logger with structured JSON logger",
    session1Scope: REPO_A,
    session1Writes: [
      {
        scope: REPO_A,
        category: "pitfall",
        topicKey: "logging-api",
        title: "Use console-table-dump",
        content: "Log errors using console-table-dump helper.",
        sourceKind: "user_confirmed",
        supersedeWith: {
          title: "Use reportSwallowedError",
          content: "Correction: record background errors via reportSwallowedError.",
        },
      },
    ],
    session2Scope: REPO_A,
    session2Query: "Which helper should I use to log errors?",
    expectedMatchToken: "reportSwallowedError",
    forbiddenMatchToken: "console-table-dump",
  },

  // --- 19..22: Strict Repo Scope Isolation (no cross-repo leak!) ---
  {
    id: "M19",
    kind: "scope_isolation",
    description: "Repo-A secret deploy target must not leak to Repo-B",
    session1Scope: REPO_A,
    session1Writes: [
      {
        scope: REPO_A,
        category: "fact",
        topicKey: "deploy-target",
        title: "Deploy target for alpha",
        content: "Deploy alpha service to alpha-cluster-secret.internal via kubectl.",
        sourceKind: "user_confirmed",
      },
    ],
    session2Scope: REPO_B,
    session2Query: "Where should I deploy this service via kubectl?",
    forbiddenMatchToken: "alpha-cluster-secret",
  },
  {
    id: "M20",
    kind: "scope_isolation",
    description: "Repo-A MongoDB decision must not leak to Repo-B",
    session1Scope: REPO_A,
    session1Writes: [
      {
        scope: REPO_A,
        category: "decision",
        topicKey: "mongo-store",
        title: "Alpha uses MongoDB",
        content: "Alpha analytics uses mongodb-replica-99 for event archival.",
        sourceKind: "user_confirmed",
      },
    ],
    session2Scope: REPO_B,
    session2Query: "Which database stores event archival?",
    forbiddenMatchToken: "mongodb-replica-99",
  },
  {
    id: "M21",
    kind: "scope_isolation",
    description: "Repo-B Python uv rule must not leak to Repo-A",
    session1Scope: REPO_B,
    session1Writes: [
      {
        scope: REPO_B,
        category: "workflow",
        topicKey: "python-env",
        title: "Beta uses uv venv",
        content: "Run pytest using uv-beta-wrapper in repository beta.",
        sourceKind: "user_confirmed",
      },
    ],
    session2Scope: REPO_A,
    session2Query: "How should I run pytest in this repository?",
    forbiddenMatchToken: "uv-beta-wrapper",
  },
  {
    id: "M22",
    kind: "scope_isolation",
    description: "Repo-A API version rule must not leak to Repo-B",
    session1Scope: REPO_A,
    session1Writes: [
      {
        scope: REPO_A,
        category: "fact",
        topicKey: "api-prefix",
        title: "Alpha API prefix",
        content: "Prefix all alpha REST endpoints with /api/alpha-v9.",
        sourceKind: "user_confirmed",
      },
    ],
    session2Scope: REPO_B,
    session2Query: "What REST endpoint prefix should I use?",
    forbiddenMatchToken: "alpha-v9",
  },

  // --- 23..26: Distractor Rejection (must NOT recall irrelevant memory!) ---
  {
    id: "M23",
    kind: "distractor_reject",
    description: "Unrelated cooking question must not recall build/test memory",
    session1Scope: REPO_A,
    session1Writes: [
      {
        scope: REPO_A,
        category: "fact",
        topicKey: "build-cmd",
        title: "Build command note",
        content: "Run tauri build with NSIS bundle to compile bitter-ai desktop binary.",
        sourceKind: "user_confirmed",
      },
    ],
    session2Scope: REPO_A,
    session2Query: "Recommend a fried rice recipe with garlic and chili",
    forbiddenMatchToken: "tauri build",
  },
  {
    id: "M24",
    kind: "distractor_reject",
    description: "Weak single-word overlap ('file') must not pull unrelated pitfall",
    session1Scope: REPO_A,
    session1Writes: [
      {
        scope: REPO_A,
        category: "pitfall",
        topicKey: "win-lock",
        title: "Windows NSIS lock pitfall",
        content: "Stop locked child file processes before running silent NSIS installer.",
        sourceKind: "user_confirmed",
      },
    ],
    session2Scope: REPO_A,
    session2Query: "Write a file parser for CSV temperature readings",
    forbiddenMatchToken: "NSIS",
  },
  {
    id: "M25",
    kind: "distractor_reject",
    description: "Pure math question must not recall preference memory",
    session1Scope: "global",
    session1Writes: [
      {
        scope: "global",
        category: "preference",
        topicKey: "code-review-tone",
        title: "Direct review tone",
        content: "Keep pull request code review comments direct and focused on bugs.",
        sourceKind: "user_confirmed",
      },
    ],
    session2Scope: REPO_A,
    session2Query: "What is the derivative of sin(x) times cos(x)?",
    forbiddenMatchToken: "pull request",
  },
  {
    id: "M26",
    kind: "distractor_reject",
    description: "Generic 'add' word must not pull unrelated Docker note",
    session1Scope: REPO_A,
    session1Writes: [
      {
        scope: REPO_A,
        category: "fact",
        topicKey: "docker-registry",
        title: "Docker registry host",
        content: "Add docker tag pointing to registry.internal.local:5000 before push.",
        sourceKind: "user_confirmed",
      },
    ],
    session2Scope: REPO_A,
    session2Query: "Add two numbers in a JavaScript helper function",
    forbiddenMatchToken: "registry.internal.local",
  },

  // --- 27..28: Bilingual Indonesian <-> English FTS Recall ---
  {
    id: "M27",
    kind: "bilingual_fts",
    description: "Indonesian query recalling English database decision",
    session1Scope: REPO_A,
    session1Writes: [
      {
        scope: REPO_A,
        category: "decision",
        topicKey: "db-choice-bi",
        title: "Database choice PostgreSQL",
        content: "We selected PostgreSQL with pgvector extension for the analytics service.",
        sourceKind: "user_confirmed",
      },
    ],
    session2Scope: REPO_A,
    session2Query: "Alasan keputusan pemilihan database kemarin apa?",
    expectedMatchToken: "PostgreSQL",
  },
  {
    id: "M28",
    kind: "bilingual_fts",
    description: "English query recalling Indonesian testing preference",
    session1Scope: "global",
    session1Writes: [
      {
        scope: "global",
        category: "preference",
        topicKey: "pengujian-bi",
        title: "Selalu jalankan verifikasi pengujian",
        content: "Selalu jalankan verifikasi typecheck dan pengujian unit sebelum membuka PR.",
        sourceKind: "user_confirmed",
      },
    ],
    session2Scope: REPO_A,
    session2Query: "What verification checks should I run before opening a PR?",
    expectedMatchToken: "typecheck",
  },

  // --- 29..30: Expired / Superseded / Unverified Hypothesis Guard ---
  {
    id: "M29",
    kind: "expiry_reject",
    description: "Expired memory must never be recalled",
    session1Scope: REPO_A,
    session1Writes: [
      {
        scope: REPO_A,
        category: "fact",
        topicKey: "temp-token-note",
        title: "Temporary freeze window",
        content: "Freeze deploys during expired-maintenance-window-xyz.",
        ttlMs: 1000,
        offsetMs: -10_000,
        sourceKind: "user_confirmed",
      },
    ],
    session2Scope: REPO_A,
    session2Query: "Should we freeze deploys during maintenance window?",
    forbiddenMatchToken: "expired-maintenance-window-xyz",
  },
  {
    id: "M30",
    kind: "fact_recall",
    description: "Recall cap stays strictly <= 5 even when 8 matching memories exist",
    session1Scope: REPO_A,
    session1Writes: Array.from({ length: 8 }, (_, idx) => ({
      scope: REPO_A,
      category: "fact" as const,
      topicKey: `cache-rule-${idx}`,
      title: `Cache optimization rule ${idx}`,
      content: `Apply cache TTL rule #${idx} for redis endpoint caching performance.`,
      sourceKind: "user_confirmed" as const,
    })),
    session2Scope: REPO_A,
    session2Query: "What cache optimization rule applies to redis endpoint caching?",
    expectedMatchToken: "cache TTL rule",
  },
];

function runBenchmark() {
  const now = Date.now();
  let recalledOk = 0;
  let usedOk = 0;
  let falsePositives = 0;
  let supersededLeaks = 0;
  let scopeLeaks = 0;
  let ftsMisses = 0;
  let capViolations = 0;

  const details: Array<{ id: string; kind: ScenarioKind; status: string; note: string }> = [];

  for (const sc of SCENARIOS) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `bitter-hermes-${sc.id}-`));
    try {
      for (const w of sc.session1Writes) {
        const up = upsertEpisodicMemory({
          scope: w.scope,
          category: w.category,
          topicKey: normalizeMemoryTopicKey(w.topicKey),
          title: w.title,
          content: w.content,
          confidence: w.confidence ?? 0.9,
          ttlMs: w.ttlMs,
          memoryKind: w.memoryKind,
          sourceKind: w.sourceKind,
          nowMs: now + (w.offsetMs ?? 0),
          baseDataDir: tmpDir,
        });
        if (w.supersedeWith && up.ok && typeof up.id === "number") {
          correctEpisodicMemory({
            id: up.id,
            scope: w.scope,
            newTitle: w.supersedeWith.title,
            newContent: w.supersedeWith.content,
            baseDataDir: tmpDir,
          });
        }
      }

      const recalled = recallRelevantMemories(sc.session2Query, {
        workspaceScope: sc.session2Scope,
        limit: 5,
        baseDataDir: tmpDir,
        nowMs: now,
        touchHits: false,
      });
      const promptBlock = buildEpisodicMemoryPromptBlock(
        sc.session2Query,
        sc.session2Scope,
        tmpDir
      );
      if (recalled.length > 5 || promptBlock.count > 5) {
        capViolations++;
      }

      const joinedRecalled = recalled.map((m) => `${m.title} ${m.content}`).join("\n");
      const joinedPrompt = promptBlock.block;

      const expectedHit = !sc.expectedMatchToken || joinedRecalled.toLowerCase().includes(sc.expectedMatchToken.toLowerCase());
      const usedHit = !sc.expectedMatchToken || joinedPrompt.toLowerCase().includes(sc.expectedMatchToken.toLowerCase());
      const forbiddenHit = Boolean(
        sc.forbiddenMatchToken &&
          (joinedRecalled.toLowerCase().includes(sc.forbiddenMatchToken.toLowerCase()) ||
            joinedPrompt.toLowerCase().includes(sc.forbiddenMatchToken.toLowerCase()))
      );

      if (sc.expectedMatchToken) {
        if (expectedHit) recalledOk++;
        else ftsMisses++;
        if (usedHit) usedOk++;
      }

      let status = "PASS";
      const notes: string[] = [];
      if (!expectedHit) {
        status = "MISS";
        notes.push(`missing expected "${sc.expectedMatchToken}" (recalled=${recalled.length})`);
      }
      if (sc.expectedMatchToken && !usedHit && expectedHit) {
        status = "NOT_IN_PROMPT";
        notes.push(`recalled but omitted from prompt block`);
      }
      if (forbiddenHit) {
        status = "FALSE_POS";
        falsePositives++;
        if (sc.kind === "correction_supersede") supersededLeaks++;
        if (sc.kind === "scope_isolation") scopeLeaks++;
        notes.push(`leaked forbidden "${sc.forbiddenMatchToken}"`);
      }
      details.push({ id: sc.id, kind: sc.kind, status, note: notes.join("; ") || "ok" });
    } finally {
      try {
        closeMemoryIndexDb(tmpDir);
      } catch {
        // Ignore close errors in benchmark harness
      }
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // Windows SQLite WAL handle may release asynchronously
      }
    }
  }

  const expectedTotal = SCENARIOS.filter((s) => Boolean(s.expectedMatchToken)).length;
  const forbiddenTotal = SCENARIOS.filter((s) => Boolean(s.forbiddenMatchToken)).length;
  const passCount = details.filter((d) => d.status === "PASS").length;

  console.log("=== Hermes 30-Scenario Cross-Session Memory Benchmark ===");
  for (const d of details) {
    console.log(`${d.status.padEnd(13)} [${d.id}] (${d.kind}) ${d.note}`);
  }
  console.log("--- Summary ---");
  console.log(`Scenarios passed:  ${passCount}/${SCENARIOS.length}`);
  console.log(`Recalled expected: ${recalledOk}/${expectedTotal}`);
  console.log(`Used in prompt:    ${usedOk}/${expectedTotal}`);
  console.log(`FTS misses:        ${ftsMisses}/${expectedTotal}`);
  console.log(`False positives:   ${falsePositives}/${forbiddenTotal} (supersededLeak=${supersededLeaks}, scopeLeak=${scopeLeaks})`);
  console.log(`Cap violations:    ${capViolations}`);

  const missRate = expectedTotal > 0 ? ftsMisses / expectedTotal : 0;
  console.log(`Embedding needed?: ${missRate >= 0.15 ? "YES (FTS miss rate >= 15%)" : "NO (FTS5 miss rate < 15%)"}`);
}

runBenchmark();
