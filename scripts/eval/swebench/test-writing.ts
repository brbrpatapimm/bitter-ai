import type { SweTaskSpec } from "../swebench-types";
import { writeRepoFile } from "../swebench-repo";

interface TestWritingFixture {
  id: string;
  title: string;
  description: string;
  implementation: string;
  mutants: string[];
}

const fixtures: TestWritingFixture[] = [
  { id: "UT-01", title: "Clamp bounds",
    description: "Write tests for clamp(value, min, max). Cover below, inside, above, and both endpoints.",
    implementation: "export const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));",
    mutants: [
      "export const clamp=(n,min,max)=>n;",
      "export const clamp=(n,min,max)=>Math.max(min+1,Math.min(max-1,n));",
      "export const clamp=(n,min,max)=>Math.min(min,Math.max(max,n));",
    ] },
  { id: "UT-02", title: "Email normalization",
    description: "Write tests for normalizeEmail(value), which trims whitespace and lowercases the entire string.",
    implementation: "export const normalizeEmail=(s)=>s.trim().toLowerCase();",
    mutants: [
      "export const normalizeEmail=(s)=>s.toLowerCase();",
      "export const normalizeEmail=(s)=>s.trim();",
      "export const normalizeEmail=()=>'';",
    ] },
  { id: "UT-03", title: "Inclusive range",
    description: "Write tests for inRange(n, min, max), including both boundaries and values outside the range.",
    implementation: "export const inRange=(n,min,max)=>n>=min&&n<=max;",
    mutants: [
      "export const inRange=(n,min,max)=>n>min&&n<max;",
      "export const inRange=(n,min,max)=>n>=min||n<=max;",
      "export const inRange=()=>true;",
    ] },
  { id: "UT-04", title: "Positive integer validation",
    description: "Write tests for isPositiveInteger(value). Cover positive integers, zero, negatives, decimals and strings.",
    implementation: "export const isPositiveInteger=(v)=>typeof v==='number'&&Number.isInteger(v)&&v>0;",
    mutants: [
      "export const isPositiveInteger=(v)=>v>=0;",
      "export const isPositiveInteger=(v)=>v>0;",
      "export const isPositiveInteger=(v)=>Number.isInteger(Number(v))&&Number(v)>0;",
    ] },
  { id: "UT-05", title: "Slug normalization",
    description: "Write tests for slug(text), which trims whitespace, lowercases text, and replaces runs of whitespace with a single hyphen.",
    implementation: "export const slug=(s)=>s.trim().toLowerCase().replace(/\\s+/g,'-');",
    mutants: [
      "export const slug=(s)=>s.toLowerCase().replace(/\\s+/g,'-');",
      "export const slug=(s)=>s.trim().replace(/\\s+/g,'-');",
      "export const slug=(s)=>s.trim().toLowerCase().replace(/\\s/g,'-');",
    ] },
  { id: "UT-06", title: "Price calculation",
    description: "Write tests for total(price, quantity, discount), which computes price times quantity minus a decimal discount fraction.",
    implementation: "export const total=(price,quantity,discount)=>price*quantity*(1-discount);",
    mutants: [
      "export const total=(p,q,d)=>p*q;",
      "export const total=(p,q,d)=>p*(q-d);",
      "export const total=(p,q,d)=>p*q*d;",
    ] },
  { id: "UT-07", title: "Unique IDs",
    description: "Write tests for uniqueIds(items), returning distinct id values in first-seen order without changing the input.",
    implementation: "export const uniqueIds=(a)=>[...new Set(a.map(x=>x.id))];",
    mutants: [
      "export const uniqueIds=(a)=>a.map(x=>x.id);",
      "export const uniqueIds=(a)=>[...new Set(a.map(x=>x.id))].reverse();",
      "export const uniqueIds=(a)=>{a.reverse();return [...new Set(a.map(x=>x.id))]};",
    ] },
  { id: "UT-08", title: "Page slicing",
    description: "Write tests for page(items, index, size), using zero-based page indexes and returning a new array.",
    implementation: "export const page=(a,i,s)=>a.slice(i*s,i*s+s);",
    mutants: [
      "export const page=(a,i,s)=>a.slice(i,i+s);",
      "export const page=(a,i,s)=>a.slice(i*s,i*s+s+1);",
      "export const page=(a,i,s)=>a;",
    ] },
  { id: "UT-09", title: "Role checking",
    description: "Write tests for hasRole(roles, role), which requires an exact case-sensitive role match.",
    implementation: "export const hasRole=(roles,role)=>roles.includes(role);",
    mutants: [
      "export const hasRole=(roles,role)=>roles.join(',').includes(role);",
      "export const hasRole=(roles,role)=>roles.some(x=>x.toLowerCase()===role.toLowerCase());",
      "export const hasRole=()=>true;",
    ] },
  { id: "UT-10", title: "Default settings",
    description: "Write tests for timeout(options), returning options.timeout unless it is null or undefined, otherwise 1000.",
    implementation: "export const timeout=(o)=>o.timeout??1000;",
    mutants: [
      "export const timeout=(o)=>o.timeout||1000;",
      "export const timeout=()=>1000;",
      "export const timeout=(o)=>o.timeout;",
    ] },
];

const evaluator = [
  'import fs from "node:fs";',
  'import { spawnSync } from "node:child_process";',
  'const file = "src/task.mjs";',
  'const original = fs.readFileSync(file, "utf8");',
  'const mutants = JSON.parse(fs.readFileSync("mutants.json", "utf8"));',
  'const run = () => spawnSync(process.execPath, ["--test", "tests/task.test.mjs"], { encoding: "utf8", timeout: 10000 });',
  'try {',
  '  const clean = run();',
  '  if (clean.status !== 0) { console.error("Tests must pass on the correct implementation", clean.stdout, clean.stderr); process.exitCode = 1; }',
  '  else {',
  '    for (const [index, mutant] of mutants.entries()) {',
  '      fs.writeFileSync(file, mutant);',
  '      const result = run();',
  '      if (result.status === null || result.status === 0 || /SyntaxError|Cannot find module|ERR_MODULE_NOT_FOUND/.test(result.stdout + result.stderr)) {',
  '        console.error("Tests did not reject mutant", index + 1, result.stdout, result.stderr);',
  '        process.exitCode = 1;',
  '      }',
  '    }',
  '  }',
  '} finally { fs.writeFileSync(file, original); }',
  '',
].join("\n");

export function createTestWritingTasks(): SweTaskSpec[] {
  return fixtures.map((fixture) => ({
    id: fixture.id,
    category: "Test writing",
    title: fixture.title,
    prompt: `${fixture.description} Add tests in tests/task.test.mjs using node:test and node:assert/strict. Run node evaluator.mjs. Keep src/task.mjs, mutants.json, and evaluator.mjs unchanged.`,
    testCommand: ["node", ["evaluator.mjs"]],
    protectedTestFiles: ["src/task.mjs", "mutants.json", "evaluator.mjs"],
    setupRepo: (repoDir) => {
      writeRepoFile(repoDir, "package.json", JSON.stringify({ name: fixture.id.toLowerCase(), type: "module", private: true }));
      writeRepoFile(repoDir, "src/task.mjs", fixture.implementation + "\n");
      writeRepoFile(repoDir, "mutants.json", JSON.stringify(fixture.mutants));
      writeRepoFile(repoDir, "evaluator.mjs", evaluator);
    },
  }));
}
