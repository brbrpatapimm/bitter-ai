import { expect, it, vi } from "vitest";
import { buildArenaCases } from "@/scripts/eval/arena-cases";
import { runArenaCases } from "@/scripts/eval/arena-runner";
import { buildMiniSweBenchTasks } from "@/scripts/eval/swebench-cases";

it("keeps the live Arena case opt-in and preserves deterministic case order", () => {
  const workspace = { tmpDataDir: "/fixture", tmpSkillsDir: "/fixture/skills" };
  const deterministic = buildArenaCases(workspace, false).map(({ id }) => id);
  const live = buildArenaCases(workspace, true).map(({ id }) => id);

  expect(deterministic).toHaveLength(90);
  expect(new Set(deterministic).size).toBe(90);
  expect(deterministic[0]).toBe("AR-INT-01");
  expect(deterministic.at(-1)).toBe("AR-P4-19");
  expect(live).toEqual([...deterministic, "AR-LIVE-01"]);
});

it("records failed Arena cases and continues collecting results", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => { });
  const pillar = "Guardrails & State" as const;
  try {
    const { results, byPillar } = await runArenaCases([
      {
        id: "failure",
        pillar,
        name: "fixture throws",
        run: () => { throw new Error("fixture error"); },
      },
      { id: "success", pillar, name: "next fixture passes", run: () => true },
    ]);
    expect(results).toMatchObject([
      { id: "failure", passed: false, error: "fixture error" },
      { id: "success", passed: true },
    ]);
    expect(byPillar.get(pillar)).toEqual({ pass: 1, total: 2 });
  } finally {
    log.mockRestore();
  }
});

it("builds 100 distinct tasks across the requested categories", () => {
  const tasks = buildMiniSweBenchTasks();
  const anotherRun = buildMiniSweBenchTasks();
  const counts = new Map<string, number>();
  for (const task of tasks) counts.set(task.category, (counts.get(task.category) ?? 0) + 1);

  expect(tasks).toHaveLength(100);
  expect(new Set(tasks.map((task) => task.id)).size).toBe(100);
  expect(Object.fromEntries(counts)).toEqual({
    "Bug fixing": 20,
    "Feature implementation": 20,
    "Refactoring": 15,
    "Test writing": 10,
    "Cross-file changes": 15,
    "Failure recovery": 10,
    "Long-context reasoning": 10,
  });
  for (const [index, task] of tasks.entries()) {
    expect(task.protectedTestFiles.length).toBeGreaterThan(0);
    expect(task.testCommand).toEqual(anotherRun[index].testCommand);
    expect(task.testCommand).not.toBe(anotherRun[index].testCommand);
  }
});
