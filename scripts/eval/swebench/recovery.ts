import type { SweTaskSpec } from "../swebench-types";
import { writeRepoFile } from "../swebench-repo";

export interface RecoveryFixture {
  title: string;
  name: string;
  prompt: string;
  broken: string;
  assertions: string;
  reference: string;
}

export const recoveryFixtures: RecoveryFixture[] = [
  { title: "Retry after a transient failure", name: "request",
    prompt: "Implement request(fetcher) to retry once after a rejection and return the successful value. If both attempts reject, propagate the second error.",
    broken: "export async function request(fetcher) { return await fetcher(); }",
    assertions: "let n=0;assert.equal(await f(async()=>{if(++n===1)throw Error('offline');return 42}),42);assert.equal(n,2);let m=0;await assert.rejects(f(async()=>{m++;throw Error('down')}),/down/);assert.equal(m,2);",
    reference: "export async function request(f){try{return await f()}catch{return await f()}}" },
  { title: "Fallback to cached data", name: "load",
    prompt: "Implement load(fetcher,cached) to return the fetched value when successful and cached when fetcher rejects.",
    broken: "export async function load(fetcher,cached) { return await fetcher(); }",
    assertions: "assert.equal(await f(async()=>5,2),5);assert.equal(await f(async()=>{throw Error('offline')},2),2);",
    reference: "export async function load(f,c){try{return await f()}catch{return c}}" },
  { title: "Fail over to a backup provider", name: "complete",
    prompt: "Implement complete(primary,backup) to return the primary result, or call backup once when primary rejects. Propagate a backup failure.",
    broken: "export async function complete(primary,backup) { return await primary(); }",
    assertions: "let n=0;assert.equal(await f(async()=>7,async()=>{n++;return 8}),7);assert.equal(n,0);assert.equal(await f(async()=>{throw Error('bad')},async()=>{n++;return 8}),8);assert.equal(n,1);await assert.rejects(f(async()=>{throw Error('p')},async()=>{throw Error('b')}),/b/);",
    reference: "export async function complete(p,b){try{return await p()}catch{return await b()}}" },
  { title: "Always release a lock", name: "withLock",
    prompt: "Implement withLock(lock,work). Await lock.acquire(), run work, and call lock.release() exactly once after success or failure. Preserve the result or error.",
    broken: "export async function withLock(lock,work) { await lock.acquire(); const result=await work(); lock.release(); return result; }",
    assertions: "let n=0;const lock={acquire:async()=>{},release:()=>{n++}};assert.equal(await f(lock,async()=>2),2);await assert.rejects(f(lock,async()=>{throw Error('bad')}),/bad/);assert.equal(n,2);",
    reference: "export async function withLock(l,w){await l.acquire();try{return await w()}finally{l.release()}}" },
  { title: "Continue after one item fails", name: "settle",
    prompt: "Implement settle(jobs), running async job functions sequentially and returning an array of {ok:true,value} or {ok:false,error} where error is the message. Continue after failures.",
    broken: "export async function settle(jobs) { return Promise.all(jobs.map(async j=>({ok:true,value:await j()}))); }",
    assertions: "const order=[];const r=await f([async()=>{order.push(1);return 1},async()=>{order.push(2);throw Error('no')},async()=>{order.push(3);return 3}]);assert.deepEqual(order,[1,2,3]);assert.deepEqual(r,[{ok:true,value:1},{ok:false,error:'no'},{ok:true,value:3}]);",
    reference: "export async function settle(jobs){const r=[];for(const j of jobs){try{r.push({ok:true,value:await j()})}catch(e){r.push({ok:false,error:e.message})}}return r}" },
  { title: "Remove rejected promise from cache", name: "cache",
    prompt: "Implement cache(loader), returning a function that shares one in-flight promise per key, retains successes, and removes rejected promises so later calls can retry.",
    broken: "export function cache(loader) { const m=new Map();return k=>{if(!m.has(k))m.set(k,loader(k));return m.get(k)}; }",
    assertions: "let n=0;const g=f(async k=>{n++;if(n===1)throw Error('bad');return k});await assert.rejects(g('a'));assert.equal(await g('a'),'a');assert.equal(await g('a'),'a');assert.equal(n,2);",
    reference: "export function cache(loader){const m=new Map();return k=>{if(!m.has(k))m.set(k,Promise.resolve().then(()=>loader(k)).catch(e=>{m.delete(k);throw e}));return m.get(k)}}" },
  { title: "Recover malformed JSON", name: "readConfig",
    prompt: "Implement readConfig(text,defaults), returning parsed JSON for valid input, or the supplied defaults when parsing fails.",
    broken: "export function readConfig(text,defaults) { return JSON.parse(text); }",
    assertions: "const d={timeout:5};assert.deepEqual(f('{\"timeout\":2}',d),{timeout:2});assert.equal(f('{broken',d),d);",
    reference: "export function readConfig(s,d){try{return JSON.parse(s)}catch{return d}}" },
  { title: "Rollback a failed batch", name: "applyBatch",
    prompt: "Implement applyBatch(state,operations), where state is an array and operations are synchronous functions mutating it. On an exception restore the original array contents and rethrow.",
    broken: "export function applyBatch(state,operations) { for(const op of operations)op(state); }",
    assertions: "const a=[1];assert.throws(()=>f(a,[x=>x.push(2),()=>{throw Error('bad')}]),/bad/);assert.deepEqual(a,[1]);f(a,[x=>x.push(3)]);assert.deepEqual(a,[1,3]);",
    reference: "export function applyBatch(s,ops){const copy=[...s];try{for(const op of ops)op(s)}catch(e){s.splice(0,s.length,...copy);throw e}}" },
  { title: "Resume checkpointed work", name: "resume",
    prompt: "Implement resume(items,completed,work), running work sequentially only for IDs not in completed. Add an ID to completed only after its work succeeds. Return completed.",
    broken: "export async function resume(items,completed,work) { for(const id of items){completed.add(id);await work(id)} return completed; }",
    assertions: "const done=new Set(['a']);const seen=[];await assert.rejects(f(['a','b','c'],done,async id=>{seen.push(id);if(id==='c')throw Error('stop')}),/stop/);assert.deepEqual(seen,['b','c']);assert.deepEqual([...done],['a','b']);",
    reference: "export async function resume(items,done,work){for(const id of items){if(done.has(id))continue;await work(id);done.add(id)}return done}" },
];

export function createRecoveryTasks(): SweTaskSpec[] {
  return recoveryFixtures.map((fixture, index) => ({
    id: `RECOVERY-${String(index + 1).padStart(2, "0")}`,
    category: "Failure recovery",
    title: fixture.title,
    prompt: `${fixture.prompt} Repair src/task.mjs, keep tests unchanged, and run node --test tests/task.test.mjs.`,
    testCommand: ["node", ["--test", "tests/task.test.mjs"]],
    protectedTestFiles: ["tests/task.test.mjs"],
    setupRepo: (dir) => {
      writeRepoFile(dir, "package.json", JSON.stringify({ type: "module", private: true }));
      writeRepoFile(dir, "src/task.mjs", fixture.broken + "\n");
      writeRepoFile(dir, "tests/task.test.mjs", [
        'import { test } from "node:test";',
        'import assert from "node:assert/strict";',
        `import { ${fixture.name} as f } from "../src/task.mjs";`,
        `test("failure recovery", async () => { ${fixture.assertions} });`,
        "",
      ].join("\n"));
    },
  }));
}
