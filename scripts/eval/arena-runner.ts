import type { ArenaCase, ArenaCaseResult, ArenaRunResult } from "./arena-types";

export async function runArenaCases(cases: ArenaCase[]): Promise<ArenaRunResult> {
  const results: ArenaCaseResult[] = [];
  const byPillar: ArenaRunResult["byPillar"] = new Map();

  for (const c of cases) {
    const t0 = Date.now();
    let passed = false;
    let errMsg: string | undefined;
    try {
      passed = Boolean(await c.run());
    } catch (e) {
      passed = false;
      errMsg = e instanceof Error ? e.message : String(e);
    }
    const durationMs = Date.now() - t0;
    results.push({ id: c.id, pillar: c.pillar, name: c.name, passed, durationMs, error: errMsg });

    const stats = byPillar.get(c.pillar) ?? { pass: 0, total: 0 };
    stats.total += 1;
    if (passed) stats.pass += 1;
    byPillar.set(c.pillar, stats);

    console.log(
      `${passed ? "PASS" : "FAIL"} [${c.id}] (${c.pillar}) ${c.name} (${durationMs}ms)${errMsg ? ` — ${errMsg}` : ""}`
    );
  }
  return { results, byPillar };
}
