// Adapted from tests/n4/86-r138-skill-health-and-legacy.test.ts at 8fdcaaf.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  finalizeBoundSkillJob,
  getSkillHealthStatus,
  recordSkillInvocationOutcome,
} from "@/lib/learning/skill-health";
import {
  bindSkillRolloutJob,
  claimBoundSkillJob,
  getWorkspaceSkillRolloutSnapshot,
  registerSkillRolloutVersion,
} from "@/lib/learning/skill-rollout";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import { POST } from "@/app/api/workforce/skills/route";
const ownerId = "owner-r138";
vi.mock("@/lib/auth",()=>({resolveAuth:vi.fn(async()=>({userId:ownerId}))}));
vi.mock("@/lib/local-fs",()=>({isLocalDesktopRuntime:()=>true}));

function baseEvidence() {
  return {
    replayMode: "simulated" as const,
    replayRunId: null,
    holdoutVerified: false,
    holdoutComparable: false,
    holdoutWinDelta: 0,
    requiredControlsPassed: false,
    policyViolations: 0,
    sampleSize: 0,
    worsenedCases: 0,
    comparisonSummary: "fixture",
  };
}

describe("Review-141 rollout consistency", () => {
  let tmpRoot: string;
  let dbDir: string;
  let ws: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-r138-suite-"));
    dbDir = path.join(tmpRoot, "data");
    ws = path.join(tmpRoot, "ws");
    fs.mkdirSync(dbDir, { recursive: true });
    fs.mkdirSync(ws, { recursive: true });
    vi.stubEnv("BITTER_DATA_DIR", dbDir);
  });

  afterEach(() => {
    closeWorkforceDb(dbDir);
    vi.unstubAllEnvs();
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  function seed(){
    const p={ownerId,workspaceRoot:ws,skillId:"review141",baseDataDir:dbDir};
    registerSkillRolloutVersion({...p,version:1, status:"active",contentHash:"stable",allowedTools:["read_file"],evidence:baseEvidence()});
    return p;
  }
  test.each(["draft","candidate","shadow"] as const)("Rollback must not activate a newer %s", (status)=>{
    const p=seed();
    registerSkillRolloutVersion({...p,version:2,parentVersion:1,status,contentHash:"candidate",allowedTools:["read_file"],evidence:baseEvidence()});
    const snapshot=()=>getWorkspaceSkillRolloutSnapshot(p);
    expect(snapshot().authorities[0]?.activeVersion).toBe(1);
    expect(snapshot().versions.find(v=>v.version===2)?.status).toBe(status);
    for(let i=0;i<3;i++){
      recordSkillInvocationOutcome({...p,version:1,outcome:"failure",eventKey:"fail-"+i});
    }
    const after=snapshot();
    const job=bindSkillRolloutJob({...p,version:2});
    const claim=job.ok?claimBoundSkillJob({jobId:job.job.jobId,baseDataDir:dbDir}):null;
    console.log("Rollback",status,JSON.stringify({active:after.authorities[0]?.activeVersion,auto:after.authorities[0]?.autoPromotionEnabled,versions:after.versions.map(v=>[v.version,v.status,v.quarantined]),runnable:claim?.runnable}));
    expect.soft(after.authorities[0]?.activeVersion).toBeNull();
    expect.soft(claim?.runnable??false).toBe(false);
  });
  test("Two conflicting completion notifications for one job produce only one terminal outcome",()=>{
    const p=seed();
    const job=bindSkillRolloutJob({...p,version:1});
    if(!job.ok) throw Error(job.error);
    const args={jobId:job.job.jobId,baseDataDir:dbDir,workspaceRoot:ws};
    expect(claimBoundSkillJob(args).runnable).toBe(true);
    const first=finalizeBoundSkillJob({...args,outcome:"success"});
    const late=finalizeBoundSkillJob({...args,outcome:"failure"});
    const h=getSkillHealthStatus(p)[0]!;
    console.log("Completion",JSON.stringify({first:first.ok&&first.job.status,late:late.ok&&late.job.status,runs:h.runs,successes:h.successes,failures:h.failures}));
    expect(h.runs).toBe(1);
  });
  test("Delivery retries with one eventKey count once through POST record_outcome", async()=>{
    seed();
    const body=JSON.stringify({action:"record_outcome",skillId:"review141",workspaceRoot:ws,version:1,outcome:"failure",eventKey:"one-failed-run"});
    for(let i=0;i<3;i++){
      const res=await POST(new Request("http://127.0.0.1:3000/api/workforce/skills",{method:"POST",body,headers:{"Content-Type":"application/json"}}));
      expect(res.status).toBe(200);
      const data=await res.json();
      console.log("API retry",JSON.stringify({runs:data.health.runs,demoted:data.demoted}));
      if(i===2){
        expect.soft(data.health.runs).toBe(1);
        expect.soft(data.health.autoDemoted).toBe(false);
      }
    }
  });
  test("Rollback still reverts to a previously approved retired version", () => {
    const p = { ownerId, workspaceRoot: ws, skillId: "review141-pos", baseDataDir: dbDir };
    registerSkillRolloutVersion({ ...p, version: 1, status: "retired", contentHash: "v1-stable", allowedTools: ["read_file"], evidence: baseEvidence() });
    registerSkillRolloutVersion({ ...p, version: 2, parentVersion: 1, status: "active", contentHash: "v2-active", allowedTools: ["read_file"], evidence: baseEvidence() });
    for (let i = 0; i < 3; i++) {
      recordSkillInvocationOutcome({ ...p, version: 2, outcome: "failure", eventKey: "v2-fail-" + i });
    }
    const snap = getWorkspaceSkillRolloutSnapshot(p);
    expect(snap.authorities[0]?.activeVersion).toBe(1);
    expect(snap.versions.find((v) => v.version === 1)?.status).toBe("active");
    expect(snap.versions.find((v) => v.version === 2)?.status).toBe("paused");
  });
});
