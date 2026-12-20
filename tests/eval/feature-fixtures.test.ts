import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { createFeatureTasks } from "@/scripts/eval/swebench/features";
import { runTestCmd } from "@/scripts/eval/swebench-repo";

const references = [
  "export const invoiceTotal=a=>a.reduce((n,x)=>n+x.price*x.quantity,0);",
  "export const firstUnique=s=>[...s].find(x=>s.indexOf(x)===s.lastIndexOf(x))??null;",
  "export const groupStatus=a=>a.reduce((o,x)=>{(o[x.status]??=[]).push(x);return o},{});",
  "export const wordCount=s=>s.trim()?s.trim().split(/\\s+/).length:0;",
  "export const duration=n=>Math.floor(n/60)+':'+String(n%60).padStart(2,'0');",
  "export const missing=(a,b)=>[...new Set(a.filter(x=>!b.includes(x)))];",
  "export const completed=a=>a.filter(x=>x.done===true).map(x=>x.id);",
  "export const average=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:null;",
  "export const initials=s=>s.trim()?s.trim().split(/\\s+/).map(x=>x[0].toUpperCase()).join(''):'';",
  "export const histogram=a=>a.reduce((o,x)=>{o[x]=(o[x]??0)+1;return o},{});",
  "export const missingFields=(o,a)=>a.filter(k=>o[k]==null||(typeof o[k]==='string'&&!o[k].trim()));",
  "export const extension=s=>{const i=s.lastIndexOf('.');return i>0?s.slice(i+1).toLowerCase():''};",
  "export const rotate=(a,n)=>a.length?[...a.slice(n%a.length),...a.slice(0,n%a.length)]:[];",
  "export const intersection=(a,b)=>[...new Set(a.filter(x=>b.includes(x)))];",
  "export const chunks=(a,n)=>{let r=[];for(let i=0;i<a.length;i+=n)r.push(a.slice(i,i+n));return r};",
  "export const mergeCounts=(a,b)=>{const r={...a};for(const [k,v] of Object.entries(b))r[k]=(r[k]??0)+v;return r};",
  "export const pick=(o,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(o,k)).map(k=>[k,o[k]]));",
  "export const partition=(a,f)=>[a.filter(f),a.filter(x=>!f(x))];",
  "export const latest=a=>a.length?a.reduce((x,y)=>y.version>x.version?y:x):null;",
  "export const mask=s=>'*'.repeat(Math.max(0,s.length-4))+s.slice(-4);",
];

const featureCases = createFeatureTasks().map((task, index) => ({
  id: task.id,
  task,
  reference: references[index],
}));

test.each(featureCases)(
  "feature fixture $id fails before implementation and passes with reference fix",
  ({ task, reference }) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `bitter-feat-${task.id}-`));
    try {
      const repo = path.join(root, task.id);
      task.setupRepo(repo);
      const initial = runTestCmd(repo, task.testCommand);
      expect(initial.passed, task.id).toBe(false);
      expect(initial.output, task.id).toContain("not implemented");
      fs.writeFileSync(path.join(repo, "src/task.mjs"), reference + "\n");
      const result = runTestCmd(repo, task.testCommand);
      expect(result.passed, `${task.id}: ${result.output}`).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
  15_000
);
