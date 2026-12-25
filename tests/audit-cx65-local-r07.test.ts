import { beforeEach, describe, expect, test, vi } from "vitest";
import type { AvailableModel } from "@/lib/models";
import { runParallelSubagents } from "@/lib/subagents/parallel";
import { reserveProviderRequest } from "@/lib/subagents/provider-slots";

const { getClientMock, isCooldownMock, markCooldownMock } = vi.hoisted(() => ({
  getClientMock: vi.fn(),
  isCooldownMock: vi.fn(),
  markCooldownMock: vi.fn(),
}));

vi.mock("@/lib/llm", () => ({
  getClientForModel: getClientMock,
  isModelOnCooldown: isCooldownMock,
  isRateLimitOrRetryableError: (err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    if (/\b401\b|\b403\b|invalid api key|unauthorized/i.test(msg)) return { retryable: false, status: 401 };
    if (/\b429\b|rate limit/i.test(msg)) return { retryable: true, status: 429 };
    return { retryable: /connection|timeout|5\d\d/i.test(msg) };
  },
  markModelTemporarilyUnavailable: markCooldownMock,
}));

function makeClient(impl: (model: string, signal?: AbortSignal) => Promise<unknown>) {
  return (id: string) => ({
    upstreamModel: id,
    client: {
      chat: {
        completions: {
          create: (_body: unknown, opts?: { signal?: AbortSignal }) => impl(id, opts?.signal),
        },
      },
    },
  });
}

describe("Sub-agent provider dispatch", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    isCooldownMock.mockReturnValue(false);
  });

  const catalog: AvailableModel[] = [
    { id: "antigravity::gemini-helium-high", name: "Helium High", supportsTools: true, available: true },
    { id: "antigravity::gemini-neon-high", name: "Neon High", supportsTools: true, available: true },
    { id: "openrouter::fast-mini", name: "Fast Mini", supportsTools: true, available: true },
    { id: "openrouter::backup-b", name: "Backup B", supportsTools: true, available: true },
    { id: "custom-9router::blocked-c", name: "Blocked C", supportsTools: true, available: true },
    { id: "openrouter::no-tools", name: "No Tools", supportsTools: false, available: true },
    { id: "openrouter::exhausted", name: "Exhausted", supportsTools: true, available: true, executionStatus: "exhausted" },
  ];

function batch(primary: string, backup?: string){
    return runParallelSubagents({
      tasks: [{role:"Reviewer",preset:"reviewer",prompt:"read-only review",allowWrite:false}],
      modelChain: backup ? [primary,backup] : [primary], parentSelectedModel:primary,
      liveModels:catalog, routingMode:"inherit_parent",allowCrossProviderFallback:Boolean(backup),
      allowedFallbackModels: backup?[backup]:undefined,
      canUseLocalFs:false,localCwd:process.cwd(),allowMutations:false,
      fileMap:new Map(),signal:new AbortController().signal
    })
  }
  function providerMonitor(){
    let active=0, peak=0
    const seen:string[]=[]
    getClientMock.mockImplementation(makeClient(async id=>{
      seen.push(id)
      if(id.startsWith('openrouter::')) throw new Error('Connection error')
      peak=Math.max(++active,peak)
      await new Promise(r=>setTimeout(r,50))
      active--
      return {choices:[{message:{role:'assistant',content:'reviewed'}}]}
    }))
    return {seen, peak:()=>peak}
  }
  test("R07: two concurrent groups using the same CLI must share one slot",async()=>{
    const m=providerMonitor(), cli=catalog[0].id
    const r=await Promise.all([batch(cli),batch(cli)])
    expect(r.flat().every(x=>x.status==='done')).toBe(true)
    expect(m.seen.filter(id => id === cli)).toHaveLength(2)
    expect(m.peak()).toBe(1)
  })
  test("R07: two API workers falling back to the same CLI must share one slot",async()=>{
    const m=providerMonitor(), cli=catalog[0].id
    const r=await runParallelSubagents({
      tasks:['one','two'].map(role=>({role,preset:'reviewer' as const,prompt:'review',allowWrite:false})),
      modelChain:[catalog[2].id,cli], parentSelectedModel:catalog[2].id,
      liveModels:catalog, routingMode:"inherit_parent", allowCrossProviderFallback:true,
      allowedFallbackModels:[cli],canUseLocalFs:false,localCwd:process.cwd(),
      allowMutations:false,fileMap:new Map(),signal:new AbortController().signal
    })
    expect(r.every(x=>x.status==='done')).toBe(true)
    expect(m.seen.filter(id => id === cli)).toHaveLength(2)
    expect(m.peak()).toBe(1)
  })
  test("R03: a missing custom reviewer in a non-empty catalog must not reach a client",async()=>{
    const m=providerMonitor()
    const r=await runParallelSubagents({
      tasks:[{role:'Reviewer',preset:'reviewer',prompt:'review',allowWrite:false}],
      modelChain:[catalog[0].id],parentSelectedModel:catalog[0].id,
      liveModels:catalog,routingMode:'custom',roleModels:{reviewer:'unknown::removed'},
      allowCrossProviderFallback:false,canUseLocalFs:false,localCwd:process.cwd(),
      allowMutations:false,fileMap:new Map(),signal:new AbortController().signal
    })
    expect(m.seen).toEqual([])
    expect(r[0].status).toBe("failed")
  })

  test("R07: an aborted waiter never acquires a CLI slot and later callers can run", async () => {
    const model = catalog[0].id;
    const active = new AbortController();
    const cancelled = new AbortController();
    const release = await reserveProviderRequest(model, active.signal);
    const queued = reserveProviderRequest(model, cancelled.signal);
    const next = reserveProviderRequest(model, active.signal);
    cancelled.abort(new Error("Stopped in queue"));
    release();
    await expect(queued).rejects.toThrow("Stopped in queue");
    const finish = await next;
    finish();
    const last = await reserveProviderRequest(model, active.signal);
    last();
  });
});
