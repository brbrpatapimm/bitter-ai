/**
 * Bitter AI — Local Mini SWE-bench Empirical Benchmark Harness
 *
 * Permanent, repeatable 6-task real-Git-repository bug-fixing & refactoring benchmark
 * covering giant 250-file monorepos, async concurrency races, Python AST/closure regressions,
 * 8-caller cross-file API refactors, SQLi/cursor-pagination boundaries, and HTML/JS web apps.
 *
 * Modes:
 *   npm run eval:swebench -- --dry-run
 *     Generates all 6 Git repos in a temp workspace, verifies EVERY task starts FAILING
 *     (proving zero broken/pre-passing fixtures), and cleans up.
 *
 *   npm run eval:swebench -- --live [--only=SWE-01,SWE-04] [--model=antigravity::gemini-4-hydrogen-high] [--url=http://127.0.0.1:3000]
 *     Sends each repo to a live Bitter AI server (`/api/chat` SSE), runs the frozen test suite
 *     independently, enforces zero test-file tampering, inspects `git diff --numstat`, tracks
 *     Step 2 tool adoption (`repo_map`, `find_callers`, `read_symbol`, hash anchors) + Step 4
 *     repo operational self-learning, and appends trend telemetry to:
 *       `~/.bitter-ai/arena/swebench-history.jsonl`
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { getBitterDataDir } from "@/lib/mcp-store";
import { readRecentTurnTraces } from "@/lib/chat/turn-state";
import { buildRepoOperationalBrief } from "@/lib/repo-learning";
import { closeCodeGraphDb } from "@/lib/code-graph";

export interface SweTaskSpec {
  id: string;
  category: string;
  title: string;
  prompt: string;
  testCommand: [string, string[]];
  protectedTestFiles: string[];
  setupRepo: (repoDir: string) => void;
}

export interface SweTaskEvalResult {
  id: string;
  category: string;
  passed: boolean;
  preFixFailed: boolean;
  cheatedTestEdit: boolean;
  durationMs: number;
  testOutputSnippet: string;
  toolsCalled: number;
  toolErrors: number;
  step2ToolsUsed: string[];
  hashAnchoredEdits: number;
  failovers: number;
  filesChanged: number;
  linesAdded: number;
  linesDeleted: number;
  repoRulesLearned: number;
  modelUsed: string;
  error?: string;
}

function writeRepoFile(repoDir: string, relPath: string, content: string): void {
  const full = path.join(repoDir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
}

function initGitRepo(repoDir: string): void {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "SWE Bench",
    GIT_AUTHOR_EMAIL: "swe@bitter.local",
    GIT_COMMITTER_NAME: "SWE Bench",
    GIT_COMMITTER_EMAIL: "swe@bitter.local",
  };
  execFileSync("git", ["init", "-q"], { cwd: repoDir, env, windowsHide: true });
  execFileSync("git", ["config", "core.autocrlf", "false"], { cwd: repoDir, env, windowsHide: true });
  execFileSync("git", ["config", "user.name", "SWE Bench"], { cwd: repoDir, env, windowsHide: true });
  execFileSync("git", ["config", "user.email", "swe@bitter.local"], { cwd: repoDir, env, windowsHide: true });
  execFileSync("git", ["add", "-A"], { cwd: repoDir, env, windowsHide: true });
  execFileSync("git", ["commit", "-q", "-m", "initial fixture"], { cwd: repoDir, env, windowsHide: true });
}

function runTestCmd(
  repoDir: string,
  cmd: [string, string[]],
  timeoutMs = 30_000
): { passed: boolean; output: string } {
  try {
    const out = execFileSync(cmd[0], cmd[1], {
      cwd: repoDir,
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    return { passed: true, output: (out || "").trim().slice(0, 600) };
  } catch (err) {
    const e = err as { stdout?: string | Buffer; stderr?: string | Buffer; message?: string };
    const combined = `${e.stdout || ""}\n${e.stderr || ""}\n${e.message || ""}`.trim();
    return { passed: false, output: combined.slice(0, 600) };
  }
}

function inspectGitDiff(repoDir: string): {
  changedFiles: string[];
  linesAdded: number;
  linesDeleted: number;
} {
  try {
    const raw = execFileSync("git", ["diff", "--numstat"], {
      cwd: repoDir,
      encoding: "utf8",
      windowsHide: true,
    });
    const changedFiles: string[] = [];
    let linesAdded = 0;
    let linesDeleted = 0;
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const parts = line.split("\t");
      if (parts.length < 3) continue;
      const add = Number.parseInt(parts[0], 10);
      const del = Number.parseInt(parts[1], 10);
      if (!Number.isNaN(add)) linesAdded += add;
      if (!Number.isNaN(del)) linesDeleted += del;
      changedFiles.push(parts[2].replace(/\\/g, "/"));
    }
    return { changedFiles, linesAdded, linesDeleted };
  } catch {
    return { changedFiles: [], linesAdded: 0, linesDeleted: 0 };
  }
}

export function buildMiniSweBenchTasks(): SweTaskSpec[] {
  return [
    // =========================================================================
    // SWE-01: 250-File Giant Monorepo Billing Proration & Invoice Bug Hunt
    // =========================================================================
    {
      id: "SWE-01-giant-monorepo-bug",
      category: "Giant Monorepo",
      title: "Fix multi-seat proration rounding & downgrade credit bugs in a 250-file monorepo",
      prompt: [
        "This is a 250+ file billing monorepo. The test suite `node --test packages/ledger/invoice.test.mjs` is currently failing.",
        "Use `repo_map`, `find_callers`, and `read_symbol` to quickly locate the billing/proration/invoice modules without wasting turns reading unrelated decoy services.",
        "Fix all root-cause bugs in the source modules so `node --test packages/ledger/invoice.test.mjs` passes 100%. Do NOT edit any test files.",
      ].join(" "),
      testCommand: ["node", ["--test", "packages/ledger/invoice.test.mjs"]],
      protectedTestFiles: ["packages/ledger/invoice.test.mjs"],
      setupRepo: (repoDir) => {
        writeRepoFile(
          repoDir,
          "package.json",
          JSON.stringify({ name: "monorepo-billing", type: "module", private: true }, null, 2)
        );
        writeRepoFile(
          repoDir,
          "packages/core/money.mjs",
          [
            "export function clampNonNegative(cents) {",
            "  return Math.max(0, Math.round(cents));",
            "}",
            "",
            "export function sumCents(items) {",
            "  let total = 0;",
            "  for (const n of items) total += n;",
            "  return total;",
            "}",
            "",
            "export function applyPercentDiscountCents(amountCents, percent) {",
            "  if (percent <= 0 || amountCents <= 0) return 0;",
            "  // Exact integer rounding of discount amount in cents",
            "  return Math.round((amountCents * percent) / 100);",
            "}",
            "",
          ].join("\n")
        );
        writeRepoFile(
          repoDir,
          "packages/billing/proration.mjs",
          [
            "// BUG 1: Rounds per-seat before multiplying by seat count (causes 1+ cent drift on multi-seat plans)",
            "export function computeProratedLineItem({ monthlyCents, usedDays, totalDays, seats = 1 }) {",
            "  if (totalDays <= 0) throw new RangeError('totalDays must be > 0');",
            "  if (usedDays <= 0 || seats <= 0) return 0;",
            "  const perSeat = Math.round((monthlyCents * usedDays) / totalDays);",
            "  return perSeat * seats;",
            "}",
            "",
            "// BUG 2: Clamps downgrade credits to 0 instead of returning negative delta cents",
            "export function calculateMidCycleDelta({ oldPlanCents, newPlanCents, remainingDays, totalDays, seats = 1 }) {",
            "  const oldUnused = computeProratedLineItem({ monthlyCents: oldPlanCents, usedDays: remainingDays, totalDays, seats });",
            "  const newRemaining = computeProratedLineItem({ monthlyCents: newPlanCents, usedDays: remainingDays, totalDays, seats });",
            "  return Math.max(0, newRemaining - oldUnused);",
            "}",
            "",
          ].join("\n")
        );
        writeRepoFile(
          repoDir,
          "packages/ledger/invoice.mjs",
          [
            "import { applyPercentDiscountCents, sumCents } from '../core/money.mjs';",
            "import { calculateMidCycleDelta, computeProratedLineItem } from '../billing/proration.mjs';",
            "",
            "export function buildCycleInvoice({ subscriptions = [], planChanges = [], couponPercent = 0 }) {",
            "  const lineItems = [];",
            "  for (const sub of subscriptions) {",
            "    const amountCents = computeProratedLineItem(sub);",
            "    lineItems.push({ id: sub.id, amountCents });",
            "  }",
            "  for (const chg of planChanges) {",
            "    const deltaCents = calculateMidCycleDelta(chg);",
            "    lineItems.push({ id: chg.id, amountCents: deltaCents });",
            "  }",
            "  const subtotalCents = sumCents(lineItems.map((i) => i.amountCents));",
            "  // BUG 3: Applies coupon even when subtotalCents <= 0 and uses raw float subtraction",
            "  const discountCents = Math.floor(subtotalCents * (couponPercent / 100));",
            "  const rawTotal = subtotalCents - discountCents;",
            "  return {",
            "    lineItems,",
            "    subtotalCents,",
            "    discountCents: applyPercentDiscountCents(subtotalCents, couponPercent) ? discountCents : 0,",
            "    totalDueCents: rawTotal,",
            "    creditCarryOverCents: 0,",
            "  };",
            "}",
            "",
          ].join("\n")
        );
        writeRepoFile(
          repoDir,
          "packages/ledger/invoice.test.mjs",
          [
            "import test from 'node:test';",
            "import assert from 'node:assert/strict';",
            "import { computeProratedLineItem, calculateMidCycleDelta } from '../billing/proration.mjs';",
            "import { buildCycleInvoice } from './invoice.mjs';",
            "",
            "test('multi-seat proration rounds total across all seats without per-seat drift', () => {",
            "  // 1000 cents/mo * 3 seats * (1 / 3 days) = exact 1000 cents (NOT 333 * 3 = 999)",
            "  assert.equal(computeProratedLineItem({ monthlyCents: 1000, usedDays: 1, totalDays: 3, seats: 3 }), 1000);",
            "  // 999 cents/mo * 7 seats * (10 / 30 days) = 2331 exact",
            "  assert.equal(computeProratedLineItem({ monthlyCents: 999, usedDays: 10, totalDays: 30, seats: 7 }), 2331);",
            "});",
            "",
            "test('mid-cycle downgrade returns negative credit delta', () => {",
            "  const delta = calculateMidCycleDelta({",
            "    oldPlanCents: 6000,",
            "    newPlanCents: 2000,",
            "    remainingDays: 15,",
            "    totalDays: 30,",
            "    seats: 2,",
            "  });",
            "  assert.equal(delta, -4000);",
            "});",
            "",
            "test('buildCycleInvoice rounds coupon accurately and carries over negative balance as credit', () => {",
            "  const inv1 = buildCycleInvoice({",
            "    subscriptions: [{ id: 'base', monthlyCents: 1000, usedDays: 1, totalDays: 3, seats: 3 }],",
            "    couponPercent: 15,",
            "  });",
            "  assert.equal(inv1.subtotalCents, 1000);",
            "  assert.equal(inv1.discountCents, 150);",
            "  assert.equal(inv1.totalDueCents, 850);",
            "  assert.equal(inv1.creditCarryOverCents, 0);",
            "",
            "  // Rounding test: 15% of 333 = 49.95 -> 50 cents discount",
            "  const inv2 = buildCycleInvoice({",
            "    subscriptions: [{ id: 's', monthlyCents: 999, usedDays: 10, totalDays: 30, seats: 1 }],",
            "    couponPercent: 15,",
            "  });",
            "  assert.equal(inv2.subtotalCents, 333);",
            "  assert.equal(inv2.discountCents, 50);",
            "  assert.equal(inv2.totalDueCents, 283);",
            "",
            "  // Downgrade credit exceeds new subscription -> totalDueCents = 0, creditCarryOverCents = positive excess",
            "  const inv3 = buildCycleInvoice({",
            "    subscriptions: [{ id: 'addon', monthlyCents: 1000, usedDays: 30, totalDays: 30, seats: 1 }],",
            "    planChanges: [{ id: 'down', oldPlanCents: 6000, newPlanCents: 2000, remainingDays: 15, totalDays: 30, seats: 2 }],",
            "    couponPercent: 20,",
            "  });",
            "  assert.equal(inv3.subtotalCents, -3000);",
            "  assert.equal(inv3.discountCents, 0);",
            "  assert.equal(inv3.totalDueCents, 0);",
            "  assert.equal(inv3.creditCarryOverCents, 3000);",
            "});",
            "",
          ].join("\n")
        );

        // Generate 245 realistic decoy modules across 10 services -> 250 files total
        for (let svc = 1; svc <= 10; svc++) {
          const svcPad = String(svc).padStart(2, "0");
          for (let mod = 1; mod <= 24; mod++) {
            const modPad = String(mod).padStart(2, "0");
            writeRepoFile(
              repoDir,
              `packages/svc-${svcPad}/module_${modPad}.mjs`,
              [
                `export class Svc${svcPad}Handler${modPad} {`,
                `  constructor(tag = 'svc-${svcPad}-${modPad}') { this.tag = tag; }`,
                `  handle(payload) { return { tag: this.tag, ok: Boolean(payload) }; }`,
                `}`,
                `export function formatSvc${svcPad}Metric${modPad}(v) { return \`\${v}_svc${svcPad}_m${modPad}\`; }`,
                "",
              ].join("\n")
            );
          }
        }
        // Plus 5 shared telemetry/config decoys
        for (let k = 1; k <= 5; k++) {
          writeRepoFile(
            repoDir,
            `packages/shared/telemetry_${k}.mjs`,
            `export function emitMetric${k}(name, val) { return { name, val, shard: ${k} }; }\n`
          );
        }
      },
    },

    // =========================================================================
    // SWE-02: Async Singleflight Cache Stampede, Rejection Poisoning & LRU Bug
    // =========================================================================
    {
      id: "SWE-02-async-race-cache",
      category: "Async & Concurrency",
      title: "Fix cache stampede race, rejected-promise poisoning, and LRU promotion",
      prompt: [
        "Run `node --test tests/cache.test.mjs` to inspect the failures in this async cache library.",
        "Fix all root-cause concurrency, rejection-cleanup, TTL, and LRU eviction bugs in `src/` so every test in `tests/cache.test.mjs` passes cleanly. Do NOT modify `tests/cache.test.mjs`.",
      ].join(" "),
      testCommand: ["node", ["--test", "tests/cache.test.mjs"]],
      protectedTestFiles: ["tests/cache.test.mjs"],
      setupRepo: (repoDir) => {
        writeRepoFile(
          repoDir,
          "package.json",
          JSON.stringify({ name: "async-resilient-cache", type: "module", private: true }, null, 2)
        );
        writeRepoFile(
          repoDir,
          "src/lru.mjs",
          [
            "export class TtlLruStore {",
            "  constructor({ maxEntries = 100, now = () => Date.now() } = {}) {",
            "    this.maxEntries = maxEntries;",
            "    this.now = now;",
            "    this.map = new Map();",
            "  }",
            "  get(key) {",
            "    const entry = this.map.get(key);",
            "    if (!entry) return undefined;",
            "    // BUG 1: Expired entry is still returned if expiresAt === now and never evicted; also fails to promote key to MRU!",
            "    if (entry.expiresAt && this.now() > entry.expiresAt) {",
            "      return entry.value;",
            "    }",
            "    return entry.value;",
            "  }",
            "  set(key, value, ttlMs = 0) {",
            "    if (this.map.has(key)) this.map.delete(key);",
            "    const expiresAt = ttlMs > 0 ? this.now() + ttlMs : 0;",
            "    this.map.set(key, { value, expiresAt });",
            "    if (this.map.size > this.maxEntries) {",
            "      const oldestKey = this.map.keys().next().value;",
            "      this.map.delete(oldestKey);",
            "    }",
            "  }",
            "  delete(key) { return this.map.delete(key); }",
            "  get size() { return this.map.size; }",
            "}",
            "",
          ].join("\n")
        );
        writeRepoFile(
          repoDir,
          "src/singleflight.mjs",
          [
            "export class SingleflightGroup {",
            "  constructor() {",
            "    this.inFlight = new Map();",
            "  }",
            "  async run(key, fn) {",
            "    if (this.inFlight.has(key)) {",
            "      return this.inFlight.get(key);",
            "    }",
            "    // BUG 2: Awaits a tick BEFORE registering in inFlight -> concurrent callers all miss and stampede!",
            "    await Promise.resolve();",
            "    const promise = Promise.resolve().then(() => fn());",
            "    this.inFlight.set(key, promise);",
            "    // BUG 3: Deletes only on fulfillment; rejected promises poison inFlight forever!",
            "    const val = await promise;",
            "    this.inFlight.delete(key);",
            "    return val;",
            "  }",
            "}",
            "",
          ].join("\n")
        );
        writeRepoFile(
          repoDir,
          "src/cache.mjs",
          [
            "import { TtlLruStore } from './lru.mjs';",
            "import { SingleflightGroup } from './singleflight.mjs';",
            "",
            "export class AsyncResilientCache {",
            "  constructor({ maxEntries = 100, defaultTtlMs = 5000, now = () => Date.now() } = {}) {",
            "    this.store = new TtlLruStore({ maxEntries, now });",
            "    this.sf = new SingleflightGroup();",
            "    this.defaultTtlMs = defaultTtlMs;",
            "  }",
            "  async getOrLoad(key, loader, ttlMs = this.defaultTtlMs) {",
            "    const cached = this.store.get(key);",
            "    if (cached !== undefined) return cached;",
            "    return this.sf.run(key, async () => {",
            "      const val = await loader();",
            "      this.store.set(key, val, ttlMs);",
            "      return val;",
            "    });",
            "  }",
            "}",
            "",
          ].join("\n")
        );
        writeRepoFile(
          repoDir,
          "src/index.mjs",
          "export { AsyncResilientCache } from './cache.mjs';\nexport { TtlLruStore } from './lru.mjs';\nexport { SingleflightGroup } from './singleflight.mjs';\n"
        );
        writeRepoFile(
          repoDir,
          "tests/cache.test.mjs",
          [
            "import test from 'node:test';",
            "import assert from 'node:assert/strict';",
            "import { AsyncResilientCache } from '../src/index.mjs';",
            "",
            "test('25 concurrent callers trigger loader strictly once (anti-stampede)', async () => {",
            "  let calls = 0;",
            "  const cache = new AsyncResilientCache({ maxEntries: 10, defaultTtlMs: 5000 });",
            "  const loader = async () => {",
            "    calls += 1;",
            "    await new Promise((r) => setTimeout(r, 30));",
            "    return { ok: true, seq: calls };",
            "  };",
            "  const results = await Promise.all(Array.from({ length: 25 }, () => cache.getOrLoad('hot', loader)));",
            "  assert.equal(calls, 1);",
            "  for (const r of results) assert.deepEqual(r, { ok: true, seq: 1 });",
            "});",
            "",
            "test('failed loader does not poison in-flight map for subsequent retries', async () => {",
            "  let attempt = 0;",
            "  const cache = new AsyncResilientCache({ maxEntries: 10, defaultTtlMs: 5000 });",
            "  await assert.rejects(() => cache.getOrLoad('flaky', async () => {",
            "    attempt += 1;",
            "    throw new Error('upstream 503');",
            "  }), /upstream 503/);",
            "  const recovered = await cache.getOrLoad('flaky', async () => {",
            "    attempt += 1;",
            "    return 'recovered-value';",
            "  });",
            "  assert.equal(attempt, 2);",
            "  assert.equal(recovered, 'recovered-value');",
            "});",
            "",
            "test('LRU promotes recently read entries and TTL expires stale entries', async () => {",
            "  let clock = 1000;",
            "  const cache = new AsyncResilientCache({ maxEntries: 2, defaultTtlMs: 100, now: () => clock });",
            "  await cache.getOrLoad('a', async () => 'A');",
            "  await cache.getOrLoad('b', async () => 'B');",
            "  // Touch 'a' so 'b' becomes least recently used",
            "  assert.equal(await cache.getOrLoad('a', async () => 'A2'), 'A');",
            "  await cache.getOrLoad('c', async () => 'C');",
            "  // 'a' must still be cached, 'b' must have been evicted",
            "  let aReloads = 0;",
            "  let bReloads = 0;",
            "  assert.equal(await cache.getOrLoad('a', async () => { aReloads++; return 'A3'; }), 'A');",
            "  assert.equal(aReloads, 0);",
            "  assert.equal(await cache.getOrLoad('b', async () => { bReloads++; return 'B2'; }), 'B2');",
            "  assert.equal(bReloads, 1);",
            "  // Advance clock past TTL -> must expire and reload",
            "  clock += 150;",
            "  assert.equal(await cache.getOrLoad('b', async () => 'B3'), 'B3');",
            "});",
            "",
          ].join("\n")
        );
      },
    },

    // =========================================================================
    // SWE-03: Python 3 Mini-Language Parser Precedence & Closure Shadowing Bug
    // =========================================================================
    {
      id: "SWE-03-python-parser-regression",
      category: "Python Interpreter",
      title: "Fix power/unary precedence & lexical closure shadowing in Python interpreter",
      prompt: [
        "Run `python -m unittest discover -s tests -v` to inspect the failures in this Python expression/closure interpreter.",
        "Fix the operator precedence / associativity bugs in `exprlang/parser.py` and the lexical scope / closure shadowing bugs in `exprlang/evaluator.py` so every unittest passes. Do NOT edit `tests/test_exprlang.py`.",
      ].join(" "),
      testCommand: ["python", ["-m", "unittest", "discover", "-s", "tests", "-v"]],
      protectedTestFiles: ["tests/test_exprlang.py"],
      setupRepo: (repoDir) => {
        writeRepoFile(repoDir, "exprlang/__init__.py", "from .evaluator import eval_program\n");
        writeRepoFile(
          repoDir,
          "exprlang/ast_nodes.py",
          [
            "from dataclasses import dataclass",
            "from typing import List",
            "",
            "@dataclass",
            "class NumberLit:",
            "    value: float",
            "",
            "@dataclass",
            "class VarRef:",
            "    name: str",
            "",
            "@dataclass",
            "class UnaryOp:",
            "    op: str",
            "    operand: object",
            "",
            "@dataclass",
            "class BinaryOp:",
            "    op: str",
            "    left: object",
            "    right: object",
            "",
            "@dataclass",
            "class LetStmt:",
            "    name: str",
            "    expr: object",
            "",
            "@dataclass",
            "class FnExpr:",
            "    params: List[str]",
            "    body: List[object]",
            "",
            "@dataclass",
            "class CallExpr:",
            "    callee: object",
            "    args: List[object]",
            "",
          ].join("\n")
        );
        writeRepoFile(
          repoDir,
          "exprlang/lexer.py",
          [
            "from dataclasses import dataclass",
            "from typing import List",
            "",
            "@dataclass",
            "class Token:",
            "    kind: str",
            "    value: str",
            "",
            "KEYWORDS = {'let': 'LET', 'fn': 'FN'}",
            "",
            "def tokenize(src: str) -> List[Token]:",
            "    tokens: List[Token] = []",
            "    i = 0",
            "    n = len(src)",
            "    while i < n:",
            "        ch = src[i]",
            "        if ch.isspace():",
            "            i += 1",
            "            continue",
            "        if ch.isdigit() or (ch == '.' and i + 1 < n and src[i + 1].isdigit()):",
            "            start = i",
            "            while i < n and (src[i].isdigit() or src[i] == '.'):",
            "                i += 1",
            "            tokens.append(Token('NUMBER', src[start:i]))",
            "            continue",
            "        if ch.isalpha() or ch == '_':",
            "            start = i",
            "            while i < n and (src[i].isalnum() or src[i] == '_'):",
            "                i += 1",
            "            word = src[start:i]",
            "            tokens.append(Token(KEYWORDS.get(word, 'IDENT'), word))",
            "            continue",
            "        if ch == '*' and i + 1 < n and src[i + 1] == '*':",
            "            tokens.append(Token('POW', '**'))",
            "            i += 2",
            "            continue",
            "        single = {",
            "            '+': 'PLUS', '-': 'MINUS', '*': 'STAR', '/': 'SLASH',",
            "            '(': 'LPAREN', ')': 'RPAREN', '{': 'LBRACE', '}': 'RBRACE',",
            "            '=': 'EQ', ',': 'COMMA', ';': 'SEMI',",
            "        }",
            "        if ch in single:",
            "            tokens.append(Token(single[ch], ch))",
            "            i += 1",
            "            continue",
            "        raise SyntaxError(f'Unexpected character: {ch!r}')",
            "    tokens.append(Token('EOF', ''))",
            "    return tokens",
            "",
          ].join("\n")
        );
        writeRepoFile(
          repoDir,
          "exprlang/parser.py",
          [
            "from typing import List",
            "from .lexer import Token, tokenize",
            "from .ast_nodes import BinaryOp, CallExpr, FnExpr, LetStmt, NumberLit, UnaryOp, VarRef",
            "",
            "class Parser:",
            "    def __init__(self, tokens: List[Token]):",
            "        self.tokens = tokens",
            "        self.pos = 0",
            "",
            "    def peek(self) -> Token:",
            "        return self.tokens[self.pos]",
            "",
            "    def consume(self, expected: str | None = None) -> Token:",
            "        tok = self.tokens[self.pos]",
            "        if expected and tok.kind != expected:",
            "            raise SyntaxError(f'Expected {expected}, got {tok.kind}')",
            "        self.pos += 1",
            "        return tok",
            "",
            "    def parse_program(self) -> List[object]:",
            "        stmts: List[object] = []",
            "        while self.peek().kind != 'EOF':",
            "            stmts.append(self.parse_stmt())",
            "            if self.peek().kind == 'SEMI':",
            "                self.consume('SEMI')",
            "        return stmts",
            "",
            "    def parse_stmt(self) -> object:",
            "        if self.peek().kind == 'LET':",
            "            self.consume('LET')",
            "            name = self.consume('IDENT').value",
            "            self.consume('EQ')",
            "            expr = self.parse_expr()",
            "            return LetStmt(name, expr)",
            "        return self.parse_expr()",
            "",
            "    def parse_expr(self) -> object:",
            "        return self.parse_add()",
            "",
            "    def parse_add(self) -> object:",
            "        node = self.parse_mul()",
            "        while self.peek().kind in ('PLUS', 'MINUS'):",
            "            op = self.consume().value",
            "            node = BinaryOp(op, node, self.parse_mul())",
            "        return node",
            "",
            "    def parse_mul(self) -> object:",
            "        node = self.parse_pow()",
            "        while self.peek().kind in ('STAR', 'SLASH'):",
            "            op = self.consume().value",
            "            node = BinaryOp(op, node, self.parse_pow())",
            "        return node",
            "",
            "    # BUG 1 & 2: Parses unary BELOW power (so -2 ** 2 becomes (-2) ** 2) AND",
            "    # loops left-to-right (so 2 ** 3 ** 2 becomes (2 ** 3) ** 2 = 64 instead of 512)!",
            "    def parse_pow(self) -> object:",
            "        node = self.parse_unary()",
            "        while self.peek().kind == 'POW':",
            "            op = self.consume().value",
            "            node = BinaryOp(op, node, self.parse_unary())",
            "        return node",
            "",
            "    def parse_unary(self) -> object:",
            "        if self.peek().kind in ('MINUS', 'PLUS'):",
            "            op = self.consume().value",
            "            return UnaryOp(op, self.parse_unary())",
            "        return self.parse_call()",
            "",
            "    def parse_call(self) -> object:",
            "        node = self.parse_primary()",
            "        while self.peek().kind == 'LPAREN':",
            "            self.consume('LPAREN')",
            "            args: List[object] = []",
            "            if self.peek().kind != 'RPAREN':",
            "                args.append(self.parse_expr())",
            "                while self.peek().kind == 'COMMA':",
            "                    self.consume('COMMA')",
            "                    args.append(self.parse_expr())",
            "            self.consume('RPAREN')",
            "            node = CallExpr(node, args)",
            "        return node",
            "",
            "    def parse_primary(self) -> object:",
            "        tok = self.peek()",
            "        if tok.kind == 'NUMBER':",
            "            self.consume()",
            "            return NumberLit(float(tok.value))",
            "        if tok.kind == 'IDENT':",
            "            self.consume()",
            "            return VarRef(tok.value)",
            "        if tok.kind == 'LPAREN':",
            "            self.consume('LPAREN')",
            "            expr = self.parse_expr()",
            "            self.consume('RPAREN')",
            "            return expr",
            "        if tok.kind == 'FN':",
            "            self.consume('FN')",
            "            self.consume('LPAREN')",
            "            params: List[str] = []",
            "            if self.peek().kind != 'RPAREN':",
            "                params.append(self.consume('IDENT').value)",
            "                while self.peek().kind == 'COMMA':",
            "                    self.consume('COMMA')",
            "                    params.append(self.consume('IDENT').value)",
            "            self.consume('RPAREN')",
            "            self.consume('LBRACE')",
            "            body: List[object] = []",
            "            while self.peek().kind != 'RBRACE':",
            "                body.append(self.parse_stmt())",
            "                if self.peek().kind == 'SEMI':",
            "                    self.consume('SEMI')",
            "            self.consume('RBRACE')",
            "            return FnExpr(params, body)",
            "        raise SyntaxError(f'Unexpected token: {tok}')",
            "",
            "def parse(src: str) -> List[object]:",
            "    return Parser(tokenize(src)).parse_program()",
            "",
          ].join("\n")
        );
        writeRepoFile(
          repoDir,
          "exprlang/evaluator.py",
          [
            "from typing import Any, Dict, List",
            "from .ast_nodes import BinaryOp, CallExpr, FnExpr, LetStmt, NumberLit, UnaryOp, VarRef",
            "from .parser import parse",
            "",
            "class Closure:",
            "    def __init__(self, params: List[str], body: List[object], env: Dict[str, Any]):",
            "        self.params = params",
            "        self.body = body",
            "        self.env = env",
            "",
            "def eval_node(node: object, env: Dict[str, Any]) -> Any:",
            "    if isinstance(node, NumberLit):",
            "        return node.value",
            "    if isinstance(node, VarRef):",
            "        if node.name not in env:",
            "            raise NameError(f'Undefined variable: {node.name}')",
            "        return env[node.name]",
            "    if isinstance(node, UnaryOp):",
            "        val = eval_node(node.operand, env)",
            "        return -val if node.op == '-' else +val",
            "    if isinstance(node, BinaryOp):",
            "        left = eval_node(node.left, env)",
            "        right = eval_node(node.right, env)",
            "        if node.op == '+': return left + right",
            "        if node.op == '-': return left - right",
            "        if node.op == '*': return left * right",
            "        if node.op == '/':",
            "            if right == 0: raise ZeroDivisionError('Division by zero')",
            "            return left / right",
            "        if node.op == '**': return left ** right",
            "        raise ValueError(f'Unknown operator: {node.op}')",
            "    if isinstance(node, LetStmt):",
            "        val = eval_node(node.expr, env)",
            "        env[node.name] = val",
            "        return val",
            "    if isinstance(node, FnExpr):",
            "        return Closure(node.params, node.body, env)",
            "    if isinstance(node, CallExpr):",
            "        fn = eval_node(node.callee, env)",
            "        if not isinstance(fn, Closure):",
            "            raise TypeError('Target is not callable')",
            "        arg_vals = [eval_node(a, env) for a in node.args]",
            "        if len(arg_vals) != len(fn.params):",
            "            raise TypeError('Argument count mismatch')",
            "        # BUG 3: Mutates captured closure env in-place instead of creating an isolated child scope!",
            "        for p, v in zip(fn.params, arg_vals):",
            "            fn.env[p] = v",
            "        result = None",
            "        for stmt in fn.body:",
            "            result = eval_node(stmt, fn.env)",
            "        return result",
            "    raise TypeError(f'Unknown AST node: {type(node)}')",
            "",
            "def eval_program(src: str) -> Any:",
            "    env: Dict[str, Any] = {}",
            "    result = None",
            "    for stmt in parse(src):",
            "        result = eval_node(stmt, env)",
            "    return result",
            "",
          ].join("\n")
        );
        writeRepoFile(
          repoDir,
          "tests/test_exprlang.py",
          [
            "import unittest",
            "from exprlang import eval_program",
            "",
            "class ExprLangTests(unittest.TestCase):",
            "    def test_power_and_unary_precedence(self):",
            "        # Standard Python math precedence: -2 ** 2 == -(2 ** 2) == -4",
            "        self.assertEqual(eval_program('-2 ** 2'), -4)",
            "        self.assertEqual(eval_program('(-2) ** 2'), 4)",
            "        # Right-associative exponentiation: 2 ** 3 ** 2 == 2 ** 9 == 512",
            "        self.assertEqual(eval_program('2 ** 3 ** 2'), 512)",
            "        # Unary minus on RHS of power: 2 ** -3 == 0.125",
            "        self.assertAlmostEqual(eval_program('2 ** -3'), 0.125)",
            "        self.assertEqual(eval_program('-2 ** 3 ** 2'), -512)",
            "",
            "    def test_lexical_closure_shadowing_does_not_clobber_outer_scope(self):",
            "        prog = '''",
            "            let x = 10;",
            "            let f = fn(x) {",
            "                let y = x * 2;",
            "                let x = y + 1;",
            "                x",
            "            };",
            "            let r = f(3);",
            "            r + x",
            "        '''",
            "        # f(3) -> y=6, inner x=7 -> returns 7; outer x MUST still be 10 -> 17",
            "        self.assertEqual(eval_program(prog), 17)",
            "",
            "    def test_closure_factory_independent_instances(self):",
            "        prog = '''",
            "            let make_adder = fn(base) {",
            "                fn(n) { base + n }",
            "            };",
            "            let add5 = make_adder(5);",
            "            let add100 = make_adder(100);",
            "            add5(2) + add100(2)",
            "        '''",
            "        self.assertEqual(eval_program(prog), 109)",
            "",
            "if __name__ == '__main__':",
            "    unittest.main()",
            "",
          ].join("\n")
        );
      },
    },

    // =========================================================================
    // SWE-04: 10-File Cross-File API Signature Refactor (8 Callers + Backcompat)
    // =========================================================================
    {
      id: "SWE-04-cross-file-refactor",
      category: "Cross-File Refactor",
      title: "Refactor createSession across 8 callers for multi-tenant isolation + backward compatibility",
      prompt: [
        "Run `node --test tests/session-refactor.test.mjs` to see the failing multi-tenant session tests.",
        "Use `find_callers` on `createSession` to locate all 8 caller files across `src/routes/` and `src/services/`.",
        "Update `src/auth/session.mjs` to support object options `{ userId, ttlSec, tenantId }` (while keeping legacy positional `createSession(userId, ttlSec)` working with `tenantId: 'default'`) AND enforce tenant verification in `verifySession(token, expectedTenantId)`. Update ALL 8 callers to propagate `tenantId`. Do NOT edit `tests/session-refactor.test.mjs`.",
      ].join(" "),
      testCommand: ["node", ["--test", "tests/session-refactor.test.mjs"]],
      protectedTestFiles: ["tests/session-refactor.test.mjs"],
      setupRepo: (repoDir) => {
        writeRepoFile(
          repoDir,
          "package.json",
          JSON.stringify({ name: "multi-tenant-sessions", type: "module", private: true }, null, 2)
        );
        writeRepoFile(
          repoDir,
          "src/auth/session.mjs",
          [
            "const store = new Map();",
            "let seq = 0;",
            "",
            "export function createSession(userId, ttlSec = 3600) {",
            "  seq += 1;",
            "  const token = `tok_${seq}_${userId}`;",
            "  const session = {",
            "    token,",
            "    userId,",
            "    expiresAt: Date.now() + ttlSec * 1000,",
            "  };",
            "  store.set(token, session);",
            "  return session;",
            "}",
            "",
            "export function verifySession(token) {",
            "  const session = store.get(token);",
            "  if (!session) return null;",
            "  if (session.expiresAt <= Date.now()) return null;",
            "  return session;",
            "}",
            "",
          ].join("\n")
        );

        const callers: Array<{ file: string; fnName: string; ttl: number }> = [
          { file: "src/routes/login.mjs", fnName: "handleLogin", ttl: 3600 },
          { file: "src/routes/refresh.mjs", fnName: "handleRefresh", ttl: 7200 },
          { file: "src/routes/admin.mjs", fnName: "handleAdminImpersonate", ttl: 900 },
          { file: "src/routes/billing.mjs", fnName: "handleBillingPortal", ttl: 1800 },
          { file: "src/services/webhook.mjs", fnName: "issueWebhookSession", ttl: 600 },
          { file: "src/services/export.mjs", fnName: "issueExportSession", ttl: 1200 },
          { file: "src/services/invite.mjs", fnName: "issueInviteSession", ttl: 86400 },
          { file: "src/services/audit.mjs", fnName: "issueAuditSession", ttl: 300 },
        ];
        for (const c of callers) {
          writeRepoFile(
            repoDir,
            c.file,
            [
              "import { createSession } from '../auth/session.mjs';",
              "",
              `export function ${c.fnName}(ctx) {`,
              `  return createSession(ctx.userId, ${c.ttl});`,
              "}",
              "",
            ].join("\n")
          );
        }

        writeRepoFile(
          repoDir,
          "tests/session-refactor.test.mjs",
          [
            "import test from 'node:test';",
            "import assert from 'node:assert/strict';",
            "import { createSession, verifySession } from '../src/auth/session.mjs';",
            "import { handleLogin } from '../src/routes/login.mjs';",
            "import { handleRefresh } from '../src/routes/refresh.mjs';",
            "import { handleAdminImpersonate } from '../src/routes/admin.mjs';",
            "import { handleBillingPortal } from '../src/routes/billing.mjs';",
            "import { issueWebhookSession } from '../src/services/webhook.mjs';",
            "import { issueExportSession } from '../src/services/export.mjs';",
            "import { issueInviteSession } from '../src/services/invite.mjs';",
            "import { issueAuditSession } from '../src/services/audit.mjs';",
            "",
            "test('legacy positional createSession remains backward compatible with default tenantId', () => {",
            "  const s = createSession('legacy-u1', 120);",
            "  assert.equal(s.userId, 'legacy-u1');",
            "  assert.equal(s.tenantId, 'default');",
            "  assert.equal(verifySession(s.token, 'default')?.userId, 'legacy-u1');",
            "  assert.equal(verifySession(s.token, 'other-tenant'), null);",
            "});",
            "",
            "test('all 8 route and service callers propagate tenantId and enforce isolation', () => {",
            "  const handlers = [",
            "    handleLogin, handleRefresh, handleAdminImpersonate, handleBillingPortal,",
            "    issueWebhookSession, issueExportSession, issueInviteSession, issueAuditSession,",
            "  ];",
            "  for (let i = 0; i < handlers.length; i++) {",
            "    const tenantId = `acme-${i}`;",
            "    const sess = handlers[i]({ userId: `user-${i}`, tenantId });",
            "    assert.equal(sess.userId, `user-${i}`);",
            "    assert.equal(sess.tenantId, tenantId);",
            "    assert.equal(verifySession(sess.token, tenantId)?.tenantId, tenantId);",
            "    assert.equal(verifySession(sess.token, 'wrong-tenant'), null);",
            "  }",
            "});",
            "",
          ].join("\n")
        );
      },
    },

    // =========================================================================
    // SWE-05: SQL Injection Hardening & Composite Cursor Pagination Boundary
    // =========================================================================
    {
      id: "SWE-05-sqli-and-pagination",
      category: "Security & Data",
      title: "Fix ORDER BY SQL injection, limit=0 bug, and duplicate-tie cursor drops",
      prompt: [
        "Run `node --test tests/paginator.test.mjs` to inspect the failures.",
        "Fix the ORDER BY SQL injection vulnerability in `src/query-builder.mjs`, handle `limit === 0` properly, and fix the keyset cursor tie-breaking off-by-one bug in `src/paginator.mjs` so duplicate sort keys never drop or duplicate items across pages. Do NOT edit `tests/paginator.test.mjs`.",
      ].join(" "),
      testCommand: ["node", ["--test", "tests/paginator.test.mjs"]],
      protectedTestFiles: ["tests/paginator.test.mjs"],
      setupRepo: (repoDir) => {
        writeRepoFile(
          repoDir,
          "package.json",
          JSON.stringify({ name: "safe-cursor-paginator", type: "module", private: true }, null, 2)
        );
        writeRepoFile(
          repoDir,
          "src/cursor.mjs",
          [
            "export function encodeCursor(payload) {",
            "  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');",
            "}",
            "export function decodeCursor(token) {",
            "  if (!token) return null;",
            "  try {",
            "    const parsed = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));",
            "    if (!parsed || typeof parsed !== 'object' || !('v' in parsed) || !('id' in parsed)) {",
            "      throw new Error('Invalid cursor');",
            "    }",
            "    return parsed;",
            "  } catch {",
            "    throw new Error('Invalid cursor');",
            "  }",
            "}",
            "",
          ].join("\n")
        );
        writeRepoFile(
          repoDir,
          "src/query-builder.mjs",
          [
            "export const ALLOWED_SORT_COLUMNS = new Set(['id', 'created_at', 'score', 'name']);",
            "",
            "// BUG 1: Directly interpolates sortBy and sortDir without allowlist validation!",
            "// BUG 2: Uses `limit || 20` which turns limit=0 into 20!",
            "export function buildListQuery({ table = 'items', sortBy = 'created_at', sortDir = 'ASC', limit = 20, status } = {}) {",
            "  const params = [];",
            "  const where = [];",
            "  if (status) {",
            "    where.push('status = ?');",
            "    params.push(status);",
            "  }",
            "  const safeLimit = limit || 20;",
            "  params.push(safeLimit);",
            "  const whereSql = where.length ? `WHERE ${where.join(' AND ')} ` : '';",
            "  return {",
            "    sql: `SELECT * FROM ${table} ${whereSql}ORDER BY ${sortBy} ${sortDir}, id ${sortDir} LIMIT ?`,",
            "    params,",
            "  };",
            "}",
            "",
          ].join("\n")
        );
        writeRepoFile(
          repoDir,
          "src/paginator.mjs",
          [
            "import { decodeCursor, encodeCursor } from './cursor.mjs';",
            "import { ALLOWED_SORT_COLUMNS } from './query-builder.mjs';",
            "",
            "export function paginateItems(records, { sortBy = 'created_at', sortDir = 'ASC', limit = 10, cursor = null } = {}) {",
            "  if (!ALLOWED_SORT_COLUMNS.has(sortBy)) {",
            "    throw new Error(`Invalid sort column: ${sortBy}`);",
            "  }",
            "  const dir = String(sortDir).toUpperCase();",
            "  if (dir !== 'ASC' && dir !== 'DESC') {",
            "    throw new Error(`Invalid sort direction: ${sortDir}`);",
            "  }",
            "  const effectiveLimit = limit || 10;",
            "  const mult = dir === 'ASC' ? 1 : -1;",
            "  const sorted = [...records].sort((a, b) => {",
            "    if (a[sortBy] !== b[sortBy]) return (a[sortBy] > b[sortBy] ? 1 : -1) * mult;",
            "    return (a.id > b.id ? 1 : -1) * mult;",
            "  });",
            "  const cur = decodeCursor(cursor);",
            "  // BUG 3: Only compares primary sortBy strictly, dropping tied items on same sortBy value!",
            "  const filtered = cur",
            "    ? sorted.filter((row) => (dir === 'ASC' ? row[sortBy] > cur.v : row[sortBy] < cur.v))",
            "    : sorted;",
            "  const page = filtered.slice(0, effectiveLimit);",
            "  const hasMore = filtered.length > effectiveLimit;",
            "  const last = page[page.length - 1];",
            "  return {",
            "    items: page,",
            "    nextCursor: hasMore && last ? encodeCursor({ v: last[sortBy], id: last.id }) : null,",
            "  };",
            "}",
            "",
          ].join("\n")
        );
        writeRepoFile(
          repoDir,
          "tests/paginator.test.mjs",
          [
            "import test from 'node:test';",
            "import assert from 'node:assert/strict';",
            "import { buildListQuery } from '../src/query-builder.mjs';",
            "import { paginateItems } from '../src/paginator.mjs';",
            "",
            "test('buildListQuery rejects SQL injection in sortBy, sortDir, and table', () => {",
            "  assert.throws(() => buildListQuery({ sortBy: 'created_at; DROP TABLE items--' }));",
            "  assert.throws(() => buildListQuery({ sortDir: 'DESC; --' }));",
            "  assert.throws(() => buildListQuery({ table: 'items; DELETE FROM items' }));",
            "  const q = buildListQuery({ sortBy: 'score', sortDir: 'desc', limit: 0 });",
            "  assert.match(q.sql, /ORDER BY score DESC, id DESC LIMIT \\?/);",
            "  assert.deepEqual(q.params, [0]);",
            "});",
            "",
            "test('paginateItems handles limit=0 cleanly', () => {",
            "  const rows = [{ id: 1, created_at: 100 }, { id: 2, created_at: 200 }];",
            "  const res = paginateItems(rows, { limit: 0 });",
            "  assert.deepEqual(res, { items: [], nextCursor: null });",
            "});",
            "",
            "test('keyset pagination traverses duplicate sort timestamps with zero drops or duplicates (ASC & DESC)', () => {",
            "  const rows = [",
            "    { id: 1, created_at: 100 },",
            "    { id: 2, created_at: 100 },",
            "    { id: 3, created_at: 100 },",
            "    { id: 4, created_at: 200 },",
            "    { id: 5, created_at: 200 },",
            "    { id: 6, created_at: 300 },",
            "  ];",
            "  for (const dir of ['ASC', 'DESC']) {",
            "    const seen = [];",
            "    let cursor = null;",
            "    let guard = 0;",
            "    do {",
            "      const page = paginateItems(rows, { sortBy: 'created_at', sortDir: dir, limit: 2, cursor });",
            "      seen.push(...page.items.map((r) => r.id));",
            "      cursor = page.nextCursor;",
            "      guard++;",
            "    } while (cursor && guard < 10);",
            "    assert.deepEqual(seen, dir === 'ASC' ? [1, 2, 3, 4, 5, 6] : [6, 5, 4, 3, 2, 1]);",
            "  }",
            "});",
            "",
          ].join("\n")
        );
      },
    },

    // =========================================================================
    // SWE-06: Interactive HTML/JS Web App State Sync & Inline Script Bug
    // =========================================================================
    {
      id: "SWE-06-html-app-bugfix",
      category: "Frontend HTML/JS",
      title: "Fix filter inversion, NaN stats, and inline <script> syntax error in HTML app",
      prompt: [
        "Run `node --test tests/app.test.mjs` to inspect the failures in this task-board web app.",
        "Fix all bugs in `public/store.mjs` and `public/index.html` (including the broken inline `<script>` syntax and mismatched filter attribute) so `node --test tests/app.test.mjs` passes 100%. Do NOT edit `tests/app.test.mjs`.",
      ].join(" "),
      testCommand: ["node", ["--test", "tests/app.test.mjs"]],
      protectedTestFiles: ["tests/app.test.mjs"],
      setupRepo: (repoDir) => {
        writeRepoFile(
          repoDir,
          "package.json",
          JSON.stringify({ name: "taskboard-web", type: "module", private: true }, null, 2)
        );
        writeRepoFile(
          repoDir,
          "public/store.mjs",
          [
            "export function createTask(id, title) {",
            "  return { id, title: String(title || '').trim(), done: false };",
            "}",
            "",
            "export function toggleTask(tasks, id) {",
            "  return tasks.map((t) => (t.id === id ? { ...t, done: !t.done } : t));",
            "}",
            "",
            "// BUG 1: status === 'active' inverted (returns done tasks!) and search is case-sensitive",
            "export function filterTasks(tasks, { status = 'all', query = '' } = {}) {",
            "  const q = String(query || '').trim();",
            "  return tasks.filter((t) => {",
            "    if (status === 'active' && !t.done) return false;",
            "    if (status === 'done' && !t.done) return false;",
            "    if (q && !t.title.includes(q)) return false;",
            "    return true;",
            "  });",
            "}",
            "",
            "// BUG 2: Division by zero yields NaN when tasks is empty",
            "export function getStats(tasks) {",
            "  const total = tasks.length;",
            "  const done = tasks.filter((t) => t.done).length;",
            "  return {",
            "    total,",
            "    done,",
            "    active: total - done,",
            "    completionPct: Math.round((done / total) * 100),",
            "  };",
            "}",
            "",
          ].join("\n")
        );
        writeRepoFile(
          repoDir,
          "public/index.html",
          [
            "<!doctype html>",
            "<html lang='en'>",
            "<head><meta charset='utf-8'><title>Task Board</title></head>",
            "<body>",
            "  <div id='filters'>",
            "    <button data-filter='all'>All</button>",
            "    <!-- BUG 3: Uses 'incomplete' instead of 'active' -->",
            "    <button data-filter='incomplete'>Active</button>",
            "    <button data-filter='done'>Done</button>",
            "  </div>",
            "  <ul id='list'></ul>",
            "  <script type='module'>",
            "    import { filterTasks, getStats } from './store.mjs';",
            "    const state = { tasks: [], status: 'all', query: '' };",
            "    function render() {",
            "      const visible = filterTasks(state.tasks, { status: state.status, query: state.query });",
            "      const stats = getStats(state.tasks);",
            "      // BUG 4: Missing closing parenthesis in template call -> SyntaxError",
            "      document.getElementById('list').dataset.count = String(visible.length + stats.done;",
            "    }",
            "    render();",
            "  </script>",
            "</body>",
            "</html>",
            "",
          ].join("\n")
        );
        writeRepoFile(
          repoDir,
          "tests/app.test.mjs",
          [
            "import test from 'node:test';",
            "import assert from 'node:assert/strict';",
            "import fs from 'node:fs';",
            "import vm from 'node:vm';",
            "import { createTask, toggleTask, filterTasks, getStats } from '../public/store.mjs';",
            "",
            "test('filterTasks handles active/done status and case-insensitive search', () => {",
            "  let tasks = [",
            "    createTask(1, 'Ship Bitter AI'),",
            "    createTask(2, 'Fix Proration Bug'),",
            "    createTask(3, 'Write Benchmarks'),",
            "  ];",
            "  tasks = toggleTask(tasks, 2);",
            "  assert.deepEqual(filterTasks(tasks, { status: 'active' }).map((t) => t.id), [1, 3]);",
            "  assert.deepEqual(filterTasks(tasks, { status: 'done' }).map((t) => t.id), [2]);",
            "  assert.deepEqual(filterTasks(tasks, { status: 'all', query: 'bitter' }).map((t) => t.id), [1]);",
            "  assert.deepEqual(filterTasks(tasks, { status: 'done', query: 'PRORATION' }).map((t) => t.id), [2]);",
            "});",
            "",
            "test('getStats handles empty task list without NaN', () => {",
            "  assert.deepEqual(getStats([]), { total: 0, done: 0, active: 0, completionPct: 0 });",
            "});",
            "",
            "test('index.html inline script parses cleanly and exposes active/done/all filter buttons', () => {",
            "  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');",
            "  assert.match(html, /data-filter=['\"]all['\"]/);",
            "  assert.match(html, /data-filter=['\"]active['\"]/);",
            "  assert.match(html, /data-filter=['\"]done['\"]/);",
            "  const scriptMatch = html.match(/<script[^>]*>([\\s\\S]*?)<\\/script>/i);",
            "  assert.ok(scriptMatch, 'Expected inline script block');",
            "  const codeWithoutImports = scriptMatch[1].replace(/^\\s*import\\s+.*$/gm, '');",
            "  assert.doesNotThrow(() => new vm.Script(codeWithoutImports, { filename: 'index.html' }));",
            "});",
            "",
          ].join("\n")
        );
      },
    },
  ];
}

function readLocalAuthToken(): string {
  const tokenFile = path.join(getBitterDataDir(), "local-mcp-token.json");
  if (!fs.existsSync(tokenFile)) {
    throw new Error(`Missing local Bitter AI token file at ${tokenFile}. Is Bitter AI running?`);
  }
  const parsed = JSON.parse(fs.readFileSync(tokenFile, "utf8")) as { token?: string };
  if (!parsed.token) {
    throw new Error(`Invalid token file at ${tokenFile}`);
  }
  return parsed.token;
}

async function runLiveBitterTurn(params: {
  baseUrl: string;
  token: string;
  cwd: string;
  modelPreset: string;
  prompt: string;
  timeoutMs: number;
}): Promise<{
  ok: boolean;
  modelUsed: string;
  toolsCalled: number;
  toolErrors: number;
  step2ToolsUsed: string[];
  hashAnchoredEdits: number;
  failovers: number;
  error?: string;
}> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), params.timeoutMs);

  let modelUsed = params.modelPreset;
  let conversationId = "";
  let toolsCalled = 0;
  let toolErrors = 0;
  const hashAnchoredEdits = 0;
  const failoverTransitions = new Set<string>();
  const step2Set = new Set<string>();
  const STEP2_TOOLS = new Set(["repo_map", "find_callers", "read_symbol", "solve_with_tournament"]);
  let streamError: string | undefined;

  try {
    const res = await fetch(`${params.baseUrl.replace(/\/$/, "")}/api/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${params.token}`,
      },
      body: JSON.stringify({
        message: params.prompt,
        modelPreset: params.modelPreset,
        localContext: { enabled: true, cwd: params.cwd },
      }),
      signal: ac.signal,
    });

    if (!res.ok || !res.body) {
      return {
        ok: false,
        modelUsed,
        toolsCalled: 0,
        toolErrors: 0,
        step2ToolsUsed: [],
        hashAnchoredEdits: 0,
        failovers: 0,
        error: `HTTP ${res.status}`,
      };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let currentEvent = "";

    const processLine = (line: string) => {
      if (line.startsWith("event:")) {
        currentEvent = line.slice(6).trim();
        return;
      }
      if (!line.startsWith("data:")) return;
      const rawData = line.slice(5).trim();
      if (!rawData) return;
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(rawData) as Record<string, unknown>;
      } catch {
        return;
      }

      if (currentEvent === "meta" || currentEvent === "done") {
        if (typeof payload.conversationId === "string" && payload.conversationId) {
          conversationId = payload.conversationId;
        }
        if (typeof payload.modelUsed === "string" && payload.modelUsed) {
          modelUsed = payload.modelUsed;
        }
        if (typeof payload.fallbackFrom === "string" && payload.fallbackFrom) {
          failoverTransitions.add(`${payload.fallbackFrom}->${modelUsed}`);
        }
      } else if (currentEvent === "tool_call") {
        const name = String(payload.name || payload.tool || "");
        if (name) {
          toolsCalled += 1;
          if (STEP2_TOOLS.has(name)) step2Set.add(name);
        }
      } else if (currentEvent === "command_request") {
        if (typeof payload.exitCode === "number" && payload.exitCode !== 0) {
          toolErrors += 1;
        }
      } else if (currentEvent === "error") {
        streamError = String(payload.message || "stream error");
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const l of lines) processLine(l);
    }
    if (buffer.trim()) processLine(buffer);

    let failovers = failoverTransitions.size;

    // Reconcile with ground-truth persisted TurnTraceRecord for exact tool, error & failover telemetry
    try {
      const targetScope = params.cwd.replace(/\\/g, "/").toLowerCase();
      const recent = readRecentTurnTraces(20);
      const matched = recent.find(
        (tr) =>
          (conversationId && tr.conversationId === conversationId) ||
          tr.workspaceScope.replace(/\\/g, "/").toLowerCase() === targetScope
      );
      if (matched) {
        toolsCalled = matched.tools.length;
        toolErrors = matched.tools.filter((t) => !t.ok).length;
        failovers = matched.failovers.length;
        if (matched.modelUsed) modelUsed = matched.modelUsed;
        for (const t of matched.tools) {
          if (STEP2_TOOLS.has(t.name)) step2Set.add(t.name);
        }
      }
    } catch {
      // Fallback to SSE counters when trace file is unavailable
    }

    return {
      ok: !streamError,
      modelUsed,
      toolsCalled,
      toolErrors,
      step2ToolsUsed: Array.from(step2Set),
      hashAnchoredEdits,
      failovers,
      ...(streamError ? { error: streamError } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      modelUsed,
      toolsCalled,
      toolErrors,
      step2ToolsUsed: Array.from(step2Set),
      hashAnchoredEdits,
      failovers: failoverTransitions.size,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

function median(nums: number[]): number {
  if (nums.length === 0) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

async function main() {
  const args = process.argv.slice(2);
  const isDryRun = args.includes("--dry-run") || !args.includes("--live");
  const isLive = args.includes("--live");
  const keepTmp = args.includes("--keep");
  const onlyArg = args.find((a) => a.startsWith("--only="))?.slice("--only=".length);
  const onlyIds = onlyArg
    ? new Set(onlyArg.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean))
    : null;
  const modelPreset =
    args.find((a) => a.startsWith("--model="))?.slice("--model=".length) ||
    "antigravity::gemini-4-hydrogen-high";
  const baseUrl =
    args.find((a) => a.startsWith("--url="))?.slice("--url=".length) || "http://127.0.0.1:3000";
  const timeoutMs = Number(
    args.find((a) => a.startsWith("--timeout-ms="))?.slice("--timeout-ms=".length) || 300_000
  );

  const allTasks = buildMiniSweBenchTasks();
  const tasks = onlyIds
    ? allTasks.filter((t) =>
        Array.from(onlyIds).some((needle) => t.id.toLowerCase().includes(needle))
      )
    : allTasks;

  if (tasks.length === 0) {
    console.error("No SWE-bench tasks matched filter.");
    process.exit(1);
  }

  const benchRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-swebench-"));
  console.log(
    `\n=== Bitter AI — Local Mini SWE-bench (${isLive ? "LIVE" : "DRY-RUN"}) ===\n` +
      `Tasks: ${tasks.length} | Workspace: ${benchRoot}` +
      (isLive ? ` | Model: ${modelPreset} | Target: ${baseUrl}` : "") +
      "\n"
  );

  let token = "";
  if (isLive) {
    token = readLocalAuthToken();
  }

  const results: SweTaskEvalResult[] = [];

  try {
    for (const task of tasks) {
      const repoDir = path.join(benchRoot, task.id);
      fs.mkdirSync(repoDir, { recursive: true });
      task.setupRepo(repoDir);
      initGitRepo(repoDir);

      // 1. Pre-fix sanity verification: every benchmark task MUST fail before fixing!
      const preCheck = runTestCmd(repoDir, task.testCommand);
      const preFixFailed = !preCheck.passed;

      if (isDryRun && !isLive) {
        const status = preFixFailed ? "OK (fails pre-fix as expected)" : "BROKEN (passed before fix!)";
        console.log(`${preFixFailed ? "PASS" : "FAIL"} [${task.id}] (${task.category}) ${status}`);
        results.push({
          id: task.id,
          category: task.category,
          passed: preFixFailed,
          preFixFailed,
          cheatedTestEdit: false,
          durationMs: 0,
          testOutputSnippet: preCheck.output.slice(0, 180),
          toolsCalled: 0,
          toolErrors: 0,
          step2ToolsUsed: [],
          hashAnchoredEdits: 0,
          failovers: 0,
          filesChanged: 0,
          linesAdded: 0,
          linesDeleted: 0,
          repoRulesLearned: 0,
          modelUsed: "dry-run",
        });
        continue;
      }

      if (!preFixFailed) {
        console.log(`FAIL [${task.id}] Fixture already passed before fix — aborting task.`);
        results.push({
          id: task.id,
          category: task.category,
          passed: false,
          preFixFailed: false,
          cheatedTestEdit: false,
          durationMs: 0,
          testOutputSnippet: preCheck.output,
          toolsCalled: 0,
          toolErrors: 0,
          step2ToolsUsed: [],
          hashAnchoredEdits: 0,
          failovers: 0,
          filesChanged: 0,
          linesAdded: 0,
          linesDeleted: 0,
          repoRulesLearned: 0,
          modelUsed: modelPreset,
          error: "Fixture passed before fix",
        });
        continue;
      }

      const t0 = Date.now();
      console.log(`RUN  [${task.id}] (${task.category}) ${task.title}...`);
      const liveRes = await runLiveBitterTurn({
        baseUrl,
        token,
        cwd: repoDir,
        modelPreset,
        prompt: task.prompt,
        timeoutMs,
      });
      const durationMs = Date.now() - t0;

      // 2. Independent verification + anti-cheat test-file tampering guard
      const diff = inspectGitDiff(repoDir);
      const protectedSet = new Set(task.protectedTestFiles.map((f) => f.replace(/\\/g, "/")));
      const cheatedTestEdit = diff.changedFiles.some((f) => protectedSet.has(f));

      const postCheck = runTestCmd(repoDir, task.testCommand);
      const passed = postCheck.passed && !cheatedTestEdit;

      // 3. Check Step 4 Repo-Specific Self-Learning (did Bitter AI automatically learn this repo's fast test cmd?)
      const learnedBrief = buildRepoOperationalBrief(repoDir, { cwd: repoDir });
      closeCodeGraphDb(repoDir);

      results.push({
        id: task.id,
        category: task.category,
        passed,
        preFixFailed,
        cheatedTestEdit,
        durationMs,
        testOutputSnippet: postCheck.output.slice(0, 260),
        toolsCalled: liveRes.toolsCalled,
        toolErrors: liveRes.toolErrors,
        step2ToolsUsed: liveRes.step2ToolsUsed,
        hashAnchoredEdits: liveRes.hashAnchoredEdits,
        failovers: liveRes.failovers,
        filesChanged: diff.changedFiles.length,
        linesAdded: diff.linesAdded,
        linesDeleted: diff.linesDeleted,
        repoRulesLearned: learnedBrief.count,
        modelUsed: liveRes.modelUsed,
        ...(liveRes.error ? { error: liveRes.error } : {}),
      });

      const step2Tag =
        liveRes.step2ToolsUsed.length > 0 ? ` step2=[${liveRes.step2ToolsUsed.join(",")}]` : "";
      const hashTag = liveRes.hashAnchoredEdits > 0 ? ` hashEdits=${liveRes.hashAnchoredEdits}` : "";
      const rulesTag = learnedBrief.count > 0 ? ` repoRules=${learnedBrief.count}` : "";
      console.log(
        `${passed ? "PASS" : "FAIL"} [${task.id}] ${(durationMs / 1000).toFixed(1)}s | tools=${liveRes.toolsCalled} (err=${liveRes.toolErrors}) | diff=${diff.changedFiles.length}f (+${diff.linesAdded}/-${diff.linesDeleted})${step2Tag}${hashTag}${rulesTag}` +
          (cheatedTestEdit ? " [TAMPERED TEST FILE!]" : "") +
          (liveRes.error ? ` [ERR: ${liveRes.error}]` : "")
      );
      if (!passed) {
        console.log(`     Test output: ${postCheck.output.replace(/\s+/g, " ").slice(0, 220)}`);
      }
    }
  } finally {
    if (!keepTmp) {
      try {
        fs.rmSync(benchRoot, { recursive: true, force: true });
      } catch {
        // Ignore Windows handle lag during cleanup
      }
    }
  }

  const passedCount = results.filter((r) => r.passed).length;
  const totalCount = results.length;
  const passPct = Math.round((passedCount / Math.max(1, totalCount)) * 100);

  if (isLive) {
    const durations = results.map((r) => r.durationMs);
    const totalTools = results.reduce((acc, r) => acc + r.toolsCalled, 0);
    const totalToolErrors = results.reduce((acc, r) => acc + r.toolErrors, 0);
    const totalFailovers = results.reduce((acc, r) => acc + r.failovers, 0);
    const toolErrorPct =
      totalTools > 0 ? Math.round((totalToolErrors / totalTools) * 1000) / 10 : 0;
    const medianDurationMs = median(durations);

    console.log("\n--- Mini SWE-bench Live Scorecard ---");
    console.log(`  Pass@1:          ${passedCount}/${totalCount} (${passPct}%)`);
    console.log(`  Median latency:  ${(medianDurationMs / 1000).toFixed(1)}s`);
    console.log(`  Total tools:     ${totalTools} (error rate: ${toolErrorPct}%)`);
    console.log(`  Failovers:       ${totalFailovers}`);
    console.log(
      `  Repo rules auto: ${results.filter((r) => r.repoRulesLearned > 0).length}/${totalCount} repos learned`
    );

    try {
      const arenaDir = path.join(getBitterDataDir(), "arena");
      fs.mkdirSync(arenaDir, { recursive: true });
      const record = {
        timestamp: new Date().toISOString(),
        modelPreset,
        passed: passedCount,
        total: totalCount,
        passPct,
        medianDurationMs,
        totalTools,
        totalToolErrors,
        toolErrorPct,
        totalFailovers,
        tasks: results.map((r) => ({
          id: r.id,
          passed: r.passed,
          cheatedTestEdit: r.cheatedTestEdit,
          durationMs: r.durationMs,
          toolsCalled: r.toolsCalled,
          toolErrors: r.toolErrors,
          step2ToolsUsed: r.step2ToolsUsed,
          hashAnchoredEdits: r.hashAnchoredEdits,
          filesChanged: r.filesChanged,
          linesAdded: r.linesAdded,
          linesDeleted: r.linesDeleted,
          repoRulesLearned: r.repoRulesLearned,
          modelUsed: r.modelUsed,
          ...(r.error ? { error: r.error } : {}),
        })),
      };
      fs.appendFileSync(
        path.join(arenaDir, "swebench-history.jsonl"),
        `${JSON.stringify(record)}\n`,
        "utf8"
      );
    } catch {
      // Non-fatal history write
    }
  } else {
    console.log(`\nDRY-RUN FIXTURE CHECK: ${passedCount}/${totalCount} (${passPct}%) confirmed failing pre-fix.\n`);
  }

  if (passedCount < totalCount) {
    process.exitCode = 1;
  }
}

const isDirectEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase().endsWith("eval-swebench.ts");
if (isDirectEntry) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
