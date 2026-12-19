import type { SweTaskSpec } from "../swebench-types";
import { writeRepoFile } from "../swebench-repo";

interface CodingFixture {
  id: string;
  title: string;
  prompt: string;
  implementation: string;
  assertions: string;
}

const fixtures: CodingFixture[] = [
  { id: "07", title: "Inclusive pagination boundaries",
    prompt: "Return the requested 1-based page and its total page count. Clamp a page outside the valid range and handle an empty list as page 1 of 0.",
    implementation: "export function page(items, page, size) { return { items: items.slice(page * size, (page + 1) * size), page, pages: Math.ceil(items.length / size) }; }",
    assertions: "assert.deepEqual(page([1,2,3,4,5], 1, 2), {items:[1,2], page:1, pages:3}); assert.deepEqual(page([1,2,3], 99, 2), {items:[3], page:2, pages:2}); assert.deepEqual(page([], 1, 2), {items:[], page:1, pages:0});" },
  { id: "08", title: "Stable case-insensitive deduplication",
    prompt: "Deduplicate strings ignoring case while preserving the spelling and order of each first occurrence.",
    implementation: "export function unique(items) { return [...new Set(items)]; }",
    assertions: "assert.deepEqual(unique(['Alpha','beta','ALPHA','Beta','gamma']), ['Alpha','beta','gamma']); assert.deepEqual(unique([]), []);" },
  { id: "09", title: "UTC calendar day calculation",
    prompt: "Count elapsed UTC calendar days between two ISO timestamps. Dates crossing midnight count as one day even when less than 24 hours elapsed.",
    implementation: "export function daysBetween(a,b) { return Math.floor((Date.parse(b)-Date.parse(a))/86400000); }",
    assertions: "assert.equal(daysBetween('2024-01-01T23:59:00Z','2024-01-02T00:01:00Z'),1); assert.equal(daysBetween('2024-02-28T00:00:00Z','2024-03-01T00:00:00Z'),2);" },
  { id: "10", title: "Preserve zero and false in defaults",
    prompt: "Normalize options by applying defaults only to missing or null values. Preserve explicit zero and false.",
    implementation: "export function options(o) { return { limit:o.limit || 10, enabled:o.enabled || true }; }",
    assertions: "assert.deepEqual(options({limit:0,enabled:false}),{limit:0,enabled:false}); assert.deepEqual(options({}),{limit:10,enabled:true});" },
  { id: "11", title: "Prevent mutation in sorting",
    prompt: "Return a new array sorted by score descending, retaining input order for ties. Do not mutate the input array.",
    implementation: "export function rank(rows) { return rows.sort((a,b)=>a.score-b.score); }",
    assertions: "const x=[{id:'a',score:1},{id:'b',score:3},{id:'c',score:3}]; assert.deepEqual(rank(x).map(r=>r.id),['b','c','a']); assert.deepEqual(x.map(r=>r.id),['a','b','c']);" },
  { id: "12", title: "Exact role authorization",
    prompt: "Grant access only when an exact role string occurs in the allowed role array. Reject partial and empty role names.",
    implementation: "export function allowed(role, roles) { return roles.join(',').includes(role); }",
    assertions: "assert.equal(allowed('admin',['admin']),true); assert.equal(allowed('min',['admin']),false); assert.equal(allowed('', ['admin']),false);" },
  { id: "13", title: "Parse key-value lines with equals",
    prompt: "Parse KEY=VALUE lines at the first equals sign. Trim keys and values, skip blank lines and comments, and preserve equals signs inside values.",
    implementation: "export function parse(text) { return Object.fromEntries(text.split('\\n').map(line=>line.split('='))); }",
    assertions: "assert.deepEqual(parse(' # note\\n A = x=y \\nB=2\\n'),{A:'x=y',B:'2'});" },
  { id: "14", title: "Retry transient failures",
    prompt: "Retry an asynchronous operation up to the supplied total number of attempts, returning its result or throwing the final error.",
    implementation: "export async function retry(fn, attempts) { return await fn(); }",
    assertions: "let n=0; assert.equal(await retry(async()=>{if(++n<3) throw Error('temporary'); return 'ok'},3),'ok'); assert.equal(n,3); let m=0; await assert.rejects(retry(async()=>{m++; throw Error('last')},2),/last/); assert.equal(m,2);" },
  { id: "15", title: "Avoid caching failed async calls",
    prompt: "Cache successful asynchronous results per key and share concurrent requests for a key. A rejected request must be evicted so the next call can retry.",
    implementation: "export function memo(fn) { const c=new Map(); return key=>{ if(!c.has(key)) c.set(key,fn(key)); return c.get(key); }; }",
    assertions: "let n=0; const f=memo(async k=>{n++; if(n===1) throw Error('temporary'); return k}); await assert.rejects(f('a')); assert.equal(await f('a'),'a'); assert.equal(await f('a'),'a'); assert.equal(n,2);" },
  { id: "16", title: "Handle URL query encoding",
    prompt: "Append a query parameter to an absolute URL using URL semantics, preserving existing parameters and the fragment.",
    implementation: "export function addQuery(url,key,value) { return url+'?'+key+'='+value; }",
    assertions: "const u=new URL(addQuery('https://example.com/p?a=1#top','q','a & b')); assert.equal(u.searchParams.get('a'),'1'); assert.equal(u.searchParams.get('q'),'a & b'); assert.equal(u.hash,'#top');" },
  { id: "17", title: "Merge partial settings",
    prompt: "Merge a settings update without mutating either input. Merge the nested theme object and retain unspecified theme fields.",
    implementation: "export function merge(base, patch) { return {...base,...patch}; }",
    assertions: "const b={theme:{mode:'dark',font:'mono'},enabled:true}; const p={theme:{mode:'light'}}; assert.deepEqual(merge(b,p),{theme:{mode:'light',font:'mono'},enabled:true}); assert.equal(b.theme.mode,'dark');" },
  { id: "18", title: "Escape HTML text",
    prompt: "Escape ampersand, less-than, greater-than, double quote, and apostrophe for safe HTML text. Existing ampersands must be escaped once.",
    implementation: "export function escapeHtml(s) { return s.replaceAll('<','&lt;').replaceAll('>','&gt;'); }",
    assertions: "assert.equal(escapeHtml(`<a x=\"1\">Tom & Jerry's</a>`),`&lt;a x=&quot;1&quot;&gt;Tom &amp; Jerry&#39;s&lt;/a&gt;`);" },
  { id: "19", title: "Preserve ordering with bounded concurrency",
    prompt: "Map asynchronous operations with no more than limit running concurrently, returning results in the input order.",
    implementation: "export async function mapLimit(items, limit, fn) { return Promise.all(items.map(fn)); }",
    assertions: "let active=0,peak=0; const out=await mapLimit([3,2,1,0],2,async n=>{active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,n*3));active--;return n*2}); assert.deepEqual(out,[6,4,2,0]); assert.ok(peak<=2);" },
  { id: "20", title: "Validate numeric input",
    prompt: "Parse a non-negative integer from a complete decimal string. Return null for empty, negative, fractional, trailing text, or non-finite input.",
    implementation: "export function parseCount(value) { const n=parseInt(value,10); return Number.isNaN(n) ? null : n; }",
    assertions: "for(const v of ['', '-1','1.5','12x','Infinity']) assert.equal(parseCount(v),null); assert.equal(parseCount('0'),0); assert.equal(parseCount('12'),12);" },
];

export function createFocusedCodingTasks(): SweTaskSpec[] {
  return fixtures.map((fixture) => ({
    id: `SWE-${fixture.id}`,
    category: "Focused coding",
    title: fixture.title,
    prompt: `${fixture.prompt} Fix src/task.mjs. Run node --test tests/task.test.mjs and do not modify tests/task.test.mjs.`,
    testCommand: ["node", ["--test", "tests/task.test.mjs"]],
    protectedTestFiles: ["tests/task.test.mjs"],
    setupRepo: (repoDir) => {
      writeRepoFile(repoDir, "package.json", JSON.stringify({ name: `fixture-${fixture.id}`, type: "module", private: true }));
      writeRepoFile(repoDir, "src/task.mjs", fixture.implementation + "\n");
      const functionName = /export (?:async )?function (\w+)/.exec(fixture.implementation)?.[1];
      if (!functionName) throw new Error(`Invalid fixture ${fixture.id}`);
      writeRepoFile(repoDir, "tests/task.test.mjs", [
        'import { test } from "node:test";',
        'import assert from "node:assert/strict";',
        `import { ${functionName} } from "../src/task.mjs";`,
        `test("acceptance", async () => { ${fixture.assertions} });`,
        "",
      ].join("\n"));
    },
  }));
}
