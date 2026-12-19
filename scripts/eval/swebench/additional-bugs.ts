import type { SweTaskSpec } from "../swebench-types";
import { writeRepoFile } from "../swebench-repo";

const fixtures = [
  {
    id: "BUG-19",
    title: "Reject duplicate order submissions",
    prompt: "Fix submitOrder so a repeated idempotency key returns the first order without creating a duplicate. Different keys create separate orders. Run the test and do not change it.",
    source: "export function submitOrder(orders,key,amount){const order={id:orders.length+1,key,amount};orders.push(order);return order;}",
    test: "const orders=[];const a=submitOrder(orders,'k',10);assert.equal(submitOrder(orders,'k',99),a);assert.equal(orders.length,1);assert.equal(submitOrder(orders,'other',4).id,2);",
    reference: "export function submitOrder(orders,key,amount){const old=orders.find(o=>o.key===key);if(old)return old;const order={id:orders.length+1,key,amount};orders.push(order);return order;}",
  },
  {
    id: "BUG-20",
    title: "Filter task statuses exactly",
    prompt: "Fix filterTasks so status 'all' returns all tasks, and any other status matches the status exactly. Preserve input order. Run the test and do not change it.",
    source: "export function filterTasks(tasks,status){return tasks.filter(t=>t.status.includes(status));}",
    test: "const x=[{status:'active'},{status:'inactive'},{status:'done'}];assert.deepEqual(filterTasks(x,'all'),x);assert.deepEqual(filterTasks(x,'active'),[x[0]]);assert.deepEqual(filterTasks(x,'none'),[]);",
    reference: "export function filterTasks(tasks,status){return status==='all'?[...tasks]:tasks.filter(t=>t.status===status)}",
  },
];

export const additionalBugReferences = fixtures.map((fixture) => fixture.reference);

export function createAdditionalBugTasks(): SweTaskSpec[] {
  return fixtures.map((fixture) => {
    const name = /export function (\w+)/.exec(fixture.source)?.[1];
    if (!name) throw new Error("Missing exported function");
    return {
      id: fixture.id,
      category: "Bug fixing",
      title: fixture.title,
      prompt: fixture.prompt + " Modify src/task.mjs and run node --test tests/task.test.mjs.",
      testCommand: ["node", ["--test", "tests/task.test.mjs"]],
      protectedTestFiles: ["tests/task.test.mjs"],
      setupRepo: (dir) => {
        writeRepoFile(dir, "package.json", JSON.stringify({ type: "module", private: true }));
        writeRepoFile(dir, "src/task.mjs", fixture.source + "\n");
        writeRepoFile(dir, "tests/task.test.mjs", [
          'import { test } from "node:test";',
          'import assert from "node:assert/strict";',
          `import { ${name} } from "../src/task.mjs";`,
          `test("regression", () => { ${fixture.test} });`,
          "",
        ].join("\n"));
      },
    };
  });
}
