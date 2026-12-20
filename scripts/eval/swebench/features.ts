import type { SweTaskSpec } from "../swebench-types";
import { writeRepoFile } from "../swebench-repo";

interface FeatureFixture {
  title: string;
  name: string;
  prompt: string;
  assertions: string;
}

const fixtures: FeatureFixture[] = [
  { title: "Sum invoice lines", name: "invoiceTotal", prompt: "Implement invoiceTotal(lines), summing price times quantity. An empty array totals zero.", assertions: "assert.equal(f([{price:4,quantity:3},{price:5,quantity:2}]),22);assert.equal(f([]),0);" },
  { title: "First unique character", name: "firstUnique", prompt: "Implement firstUnique(text), returning the first case-sensitive character appearing once, or null.", assertions: "assert.equal(f('aabccd'),'b');assert.equal(f('aabb'),null);assert.equal(f('aA'),'a');" },
  { title: "Group by status", name: "groupStatus", prompt: "Implement groupStatus(items), grouping each item by its status and preserving order. Return an object.", assertions: "assert.deepEqual(f([{status:'a',v:1},{status:'b',v:2},{status:'a',v:3}]),{a:[{status:'a',v:1},{status:'a',v:3}],b:[{status:'b',v:2}]});assert.deepEqual(f([]),{});" },
  { title: "Count words", name: "wordCount", prompt: "Implement wordCount(text), counting whitespace-separated words; empty or whitespace-only text has zero words.", assertions: "assert.equal(f('  one  two\\nthree '),3);assert.equal(f('  '),0);" },
  { title: "Format elapsed time", name: "duration", prompt: "Implement duration(seconds), formatting non-negative whole seconds as M:SS, with minutes allowed above 59.", assertions: "assert.equal(f(0),'0:00');assert.equal(f(65),'1:05');assert.equal(f(3600),'60:00');" },
  { title: "Find missing values", name: "missing", prompt: "Implement missing(expected, actual), returning expected values absent from actual in expected order without duplicates.", assertions: "assert.deepEqual(f(['a','b','b','c'],['a']),['b','c']);assert.deepEqual(f([],['a']),[]);" },
  { title: "Filter completed work", name: "completed", prompt: "Implement completed(tasks), returning task IDs in order for tasks whose done property is exactly true.", assertions: "assert.deepEqual(f([{id:1,done:true},{id:2,done:1},{id:3,done:false},{id:4,done:true}]),[1,4]);" },
  { title: "Safe average", name: "average", prompt: "Implement average(numbers), returning null for an empty array and arithmetic mean otherwise.", assertions: "assert.equal(f([]),null);assert.equal(f([2,4,9]),5);assert.equal(f([0]),0);" },
  { title: "Build initials", name: "initials", prompt: "Implement initials(name), returning uppercase first letters of whitespace-separated words, or empty string.", assertions: "assert.equal(f('  ada   lovelace '),'AL');assert.equal(f(''), '');" },
  { title: "Compute histogram", name: "histogram", prompt: "Implement histogram(items), counting case-sensitive string occurrences in a plain object.", assertions: "assert.deepEqual(f(['a','b','a','A']),{a:2,b:1,A:1});assert.deepEqual(f([]),{});" },
  { title: "Validate required fields", name: "missingFields", prompt: "Implement missingFields(record, names), listing field names whose value is null, undefined, or an empty trimmed string. Preserve names order and treat zero and false as present.", assertions: "assert.deepEqual(f({a:0,b:false,c:' ',d:null},['a','b','c','d','e']),['c','d','e']);" },
  { title: "File extension", name: "extension", prompt: "Implement extension(name), returning the lowercase suffix after the last dot, or empty string for no extension or a leading-dot-only filename.", assertions: "assert.equal(f('archive.TAR.GZ'),'gz');assert.equal(f('.env'),'');assert.equal(f('readme'),'');" },
  { title: "Rotate items", name: "rotate", prompt: "Implement rotate(items, count), returning a new array rotated left by a non-negative count; an empty array stays empty.", assertions: "const a=[1,2,3];assert.deepEqual(f(a,4),[2,3,1]);assert.deepEqual(a,[1,2,3]);assert.deepEqual(f([],8),[]);" },
  { title: "Distinct intersection", name: "intersection", prompt: "Implement intersection(left,right), returning distinct values appearing in both arrays in left order.", assertions: "assert.deepEqual(f([3,2,3,1],[1,3]),[3,1]);assert.deepEqual(f([],['x']),[]);" },
  { title: "Chunk an array", name: "chunks", prompt: "Implement chunks(items,size), splitting into consecutive arrays of positive size, including a final partial chunk.", assertions: "assert.deepEqual(f([1,2,3,4,5],2),[[1,2],[3,4],[5]]);assert.deepEqual(f([],3),[]);" },
  { title: "Merge counters", name: "mergeCounts", prompt: "Implement mergeCounts(a,b), returning a new object with numeric values summed per key and without changing the inputs.", assertions: "const a={x:2},b={x:3,y:4};assert.deepEqual(f(a,b),{x:5,y:4});assert.deepEqual(a,{x:2});" },
  { title: "Pick allowed fields", name: "pick", prompt: "Implement pick(record,keys), returning a plain object containing only own properties named in keys, including false and zero.", assertions: "assert.deepEqual(f({a:0,b:false,c:2},['a','b','missing']),{a:0,b:false});" },
  { title: "Stable partition", name: "partition", prompt: "Implement partition(items,predicate), returning [matching, nonmatching] arrays while preserving input order.", assertions: "assert.deepEqual(f([1,2,3,4],x=>x%2===0),[[2,4],[1,3]]);assert.deepEqual(f([],()=>true),[[],[]]);" },
  { title: "Select latest version", name: "latest", prompt: "Implement latest(records), returning the record with the greatest numeric version, or null for an empty array.", assertions: "const a={version:2},b={version:5};assert.equal(f([a,b]),b);assert.equal(f([]),null);" },
  { title: "Mask identifiers", name: "mask", prompt: "Implement mask(text), replacing every character except the last four with an asterisk; strings of length four or less are returned unchanged.", assertions: "assert.equal(f('12345678'),'****5678');assert.equal(f('1234'),'1234');assert.equal(f(''),'');" },
];

export function createFeatureTasks(): SweTaskSpec[] {
  return fixtures.map((fixture, index) => ({
    id: `FEATURE-${String(index + 1).padStart(2, "0")}`,
    category: "Feature implementation",
    correlatedFamily: `feature-contract-${String(index + 1).padStart(2, "0")}`,
    title: fixture.title,
    prompt: `${fixture.prompt} Implement src/task.mjs and run node --test tests/task.test.mjs. Do not change tests/task.test.mjs.`,
    testCommand: ["node", ["--test", "tests/task.test.mjs"]],
    protectedTestFiles: ["tests/task.test.mjs"],
    setupRepo: (repoDir) => {
      writeRepoFile(repoDir, "package.json", JSON.stringify({ type: "module", private: true }));
      writeRepoFile(repoDir, "src/task.mjs", `export function ${fixture.name}() { throw new Error("not implemented"); }\n`);
      writeRepoFile(repoDir, "tests/task.test.mjs", [
        'import { test } from "node:test";',
        'import assert from "node:assert/strict";',
        `import { ${fixture.name} as f } from "../src/task.mjs";`,
        `test("acceptance", () => { ${fixture.assertions} });`,
        "",
      ].join("\n"));
    },
  }));
}
