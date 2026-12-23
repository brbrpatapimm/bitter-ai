import "server-only";

import os from "node:os";
import { getCdpPool } from "@/lib/browser/pool";

export interface MachineIdentityProfile {
  platform: string;
  arch: string;
  nodeVersion: string;
  cpuModel: string;
  cpuCores: number;
  totalRamMb: number;
  capturedAt: string;
}

export interface RuntimeResourceSnapshot {
  rssBytes: number;
  heapUsedBytes: number;
  activeJobs: number;
  queuedJobs: number;
  cdpBrowserContexts: number;
  trackedHandles: number;
  maxConcurrent: number;
  maxConcurrentPerWorkspace: number;
  backpressureActive: boolean;
  byWorkspace: Record<string, { active: number; queued: number }>;
  timestampMs: number;
}

export type ScheduledWorkKind = "background_job" | "browser" | "indexing" | "general";

export interface ResourceBudgetConfig {
  maxConcurrent: number;
  maxConcurrentPerWorkspace: number;
  maxQueuedPerWorkspace: number;
  maxGlobalQueued: number;
}

export interface ScheduledWorkItem {
  jobId: string;
  slotToken: string;
  workKind: ScheduledWorkKind;
  workspaceId: string;
  enqueuedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  queueWaitMs: number;
  workMs: number;
  status: "queued" | "running" | "completed" | "stopped" | "failed";
  generation: number;
  released: boolean;
}

export interface CycleTimingSample {
  cycle: number;
  phase: "cold" | "warm";
  queueWaitMs: number;
  workMs: number;
  stopLatencyMs: number;
  rssBytes: number;
  heapUsedBytes: number;
  activeJobsAfter: number;
  browserContextsAfter: number;
  handlesAfter: number;
}

export function captureMachineProfile(): MachineIdentityProfile {
  const cpus = os.cpus();
  return {
    platform: `${process.platform}-${os.release()}`,
    arch: process.arch,
    nodeVersion: process.version,
    cpuModel: cpus[0]?.model ?? "unknown",
    cpuCores: cpus.length,
    totalRamMb: Math.round(os.totalmem() / (1024 * 1024)),
    capturedAt: new Date().toISOString(),
  };
}

export function computePercentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx];
}

export function detectMedianRegression(
  baselineMedian: number,
  batch1Samples: number[],
  batch2Samples: number[],
  thresholdRatio = 0.1
): { regressed: boolean; batch1Median: number; batch2Median: number } {
  const m1 = computePercentile(batch1Samples, 0.5);
  const m2 = computePercentile(batch2Samples, 0.5);
  const limit = baselineMedian * (1 + thresholdRatio);
  return {
    regressed: baselineMedian > 0 && m1 > limit && m2 > limit,
    batch1Median: m1,
    batch2Median: m2,
  };
}

export class ResourceBudgetScheduler {
  private readonly cfg: ResourceBudgetConfig;
  private readonly items = new Map<string, ScheduledWorkItem>();
  private readonly queue: string[] = [];
  private readonly running = new Map<
    string,
    { workspaceId: string; slotToken: string; controller: AbortController; disposeOnce: () => void }
  >();
  private readonly runners = new Map<string, (signal: AbortSignal) => Promise<void>>();
  private readonly disposers = new Map<string, () => void>();
  private readonly activeHandles = new Set<string>();
  private generationCounter = 0;

  constructor(config?: Partial<ResourceBudgetConfig>) {
    this.cfg = {
      maxConcurrent: Math.max(1, config?.maxConcurrent ?? 2),
      maxConcurrentPerWorkspace: Math.max(1, config?.maxConcurrentPerWorkspace ?? 1),
      maxQueuedPerWorkspace: Math.max(1, config?.maxQueuedPerWorkspace ?? 4),
      maxGlobalQueued: Math.max(1, config?.maxGlobalQueued ?? 16),
    };
  }

  registerHandle(handleId: string): void {
    this.activeHandles.add(handleId);
  }

  releaseHandle(handleId: string): void {
    this.activeHandles.delete(handleId);
  }

  hasJob(jobId: string): boolean {
    const item = this.items.get(jobId);
    return Boolean(item && (item.status === "queued" || item.status === "running"));
  }

  snapshot(): RuntimeResourceSnapshot {
    const mem = process.memoryUsage();
    const byWorkspace: Record<string, { active: number; queued: number }> = {};
    for (const r of this.running.values()) {
      const entry = byWorkspace[r.workspaceId] ?? { active: 0, queued: 0 };
      entry.active += 1;
      byWorkspace[r.workspaceId] = entry;
    }
    for (const id of this.queue) {
      const ws = this.items.get(id)?.workspaceId;
      if (!ws) continue;
      const entry = byWorkspace[ws] ?? { active: 0, queued: 0 };
      entry.queued += 1;
      byWorkspace[ws] = entry;
    }
    const backpressureActive =
      this.running.size >= this.cfg.maxConcurrent ||
      this.queue.length >= this.cfg.maxGlobalQueued ||
      Object.values(byWorkspace).some((w) => w.queued >= this.cfg.maxQueuedPerWorkspace);

    return {
      rssBytes: mem.rss,
      heapUsedBytes: mem.heapUsed,
      activeJobs: this.running.size,
      queuedJobs: this.queue.length,
      cdpBrowserContexts: getCdpPool().size,
      trackedHandles: this.activeHandles.size,
      maxConcurrent: this.cfg.maxConcurrent,
      maxConcurrentPerWorkspace: this.cfg.maxConcurrentPerWorkspace,
      backpressureActive,
      byWorkspace,
      timestampMs: Date.now(),
    };
  }

  getItem(jobId: string): ScheduledWorkItem | null {
    return this.items.get(jobId) ?? null;
  }

  enqueue(params: {
    jobId: string;
    workspaceId: string;
    workKind?: ScheduledWorkKind;
    run: (signal: AbortSignal) => Promise<void>;
    dispose?: () => void;
  }): { accepted: true; item: ScheduledWorkItem } | { accepted: false; code: "queue_full" | "workspace_quota_exceeded" | "duplicate_job"; reason: string } {
    if (this.items.has(params.jobId)) {
      return { accepted: false, code: "duplicate_job", reason: `Job ${params.jobId} already exists.` };
    }
    if (this.queue.length >= this.cfg.maxGlobalQueued) {
      return { accepted: false, code: "queue_full", reason: `Global queue capacity (${this.cfg.maxGlobalQueued}) reached.` };
    }
    const wsQueued = this.queue.filter((id) => this.items.get(id)?.workspaceId === params.workspaceId).length;
    if (wsQueued >= this.cfg.maxQueuedPerWorkspace) {
      return {
        accepted: false,
        code: "workspace_quota_exceeded",
        reason: `Workspace ${params.workspaceId} reached queue limit (${this.cfg.maxQueuedPerWorkspace}).`,
      };
    }
    this.generationCounter += 1;
    const slotToken = `slot_${this.generationCounter}_${params.jobId}`;
    const item: ScheduledWorkItem = {
      jobId: params.jobId,
      slotToken,
      workKind: params.workKind ?? "general",
      workspaceId: params.workspaceId,
      enqueuedAt: Date.now(),
      startedAt: null,
      finishedAt: null,
      queueWaitMs: 0,
      workMs: 0,
      status: "queued",
      generation: this.generationCounter,
      released: false,
    };
    this.items.set(params.jobId, item);
    this.runners.set(params.jobId, params.run);
    if (params.dispose) this.disposers.set(params.jobId, params.dispose);
    this.queue.push(params.jobId);
    this.pump();
    return { accepted: true, item };
  }

  private runningCountForWorkspace(workspaceId: string): number {
    let count = 0;
    for (const r of this.running.values()) {
      if (r.workspaceId === workspaceId) count += 1;
    }
    return count;
  }

  private pump(): void {
    while (this.running.size < this.cfg.maxConcurrent && this.queue.length > 0) {
      const nextIdx = this.queue.findIndex((id) => {
        const ws = this.items.get(id)?.workspaceId;
        return Boolean(ws && this.runningCountForWorkspace(ws) < this.cfg.maxConcurrentPerWorkspace);
      });
      if (nextIdx < 0) break;
      const [jobId] = this.queue.splice(nextIdx, 1);
      const item = this.items.get(jobId);
      const runner = this.runners.get(jobId);
      if (!item || !runner || item.status !== "queued") continue;

      const controller = new AbortController();
      const rawDispose = this.disposers.get(jobId) ?? (() => undefined);
      let disposed = false;
      const disposeOnce = () => {
        if (disposed) return;
        disposed = true;
        item.released = true;
        try {
          rawDispose();
        } catch {
          // ignore dispose error
        }
      };
      item.status = "running";
      item.startedAt = Date.now();
      item.queueWaitMs = Math.max(0, item.startedAt - item.enqueuedAt);
      this.running.set(jobId, {
        workspaceId: item.workspaceId,
        slotToken: item.slotToken,
        controller,
        disposeOnce,
      });

      void (async () => {
        try {
          await runner(controller.signal);
          if (item.status === "running") {
            item.status = controller.signal.aborted ? "stopped" : "completed";
          }
        } catch {
          if (item.status === "running") {
            item.status = controller.signal.aborted ? "stopped" : "failed";
          }
        } finally {
          item.finishedAt = Date.now();
          item.workMs = Math.max(0, item.finishedAt - (item.startedAt ?? item.finishedAt));
          disposeOnce();
          this.running.delete(jobId);
          this.runners.delete(jobId);
          this.disposers.delete(jobId);
          this.pump();
        }
      })();
    }
  }

  /** High-priority Stop lane: never blocked by queue saturation. */
  stopJob(jobId: string): { stopped: boolean; stopLatencyMs: number } {
    const t0 = Date.now();
    const qIdx = this.queue.indexOf(jobId);
    if (qIdx >= 0) {
      this.queue.splice(qIdx, 1);
      const item = this.items.get(jobId);
      if (item) {
        item.status = "stopped";
        item.finishedAt = Date.now();
        item.released = true;
      }
      const disp = this.disposers.get(jobId);
      if (disp) {
        try { disp(); } catch { /* ignore */ }
      }
      this.runners.delete(jobId);
      this.disposers.delete(jobId);
      return { stopped: true, stopLatencyMs: Date.now() - t0 };
    }
    const active = this.running.get(jobId);
    if (active) {
      const item = this.items.get(jobId);
      if (item) item.status = "stopped";
      active.controller.abort("user_stop");
      active.disposeOnce();
      return { stopped: true, stopLatencyMs: Date.now() - t0 };
    }
    return { stopped: false, stopLatencyMs: Date.now() - t0 };
  }

  stopAll(): { stoppedCount: number; stopLatencyMs: number } {
    const t0 = Date.now();
    const ids = [...this.queue, ...this.running.keys()];
    let stoppedCount = 0;
    for (const id of ids) {
      if (this.stopJob(id).stopped) stoppedCount += 1;
    }
    return { stoppedCount, stopLatencyMs: Date.now() - t0 };
  }
}

const gSched = globalThis as unknown as { __bitterResourceScheduler?: ResourceBudgetScheduler };

export function getSharedResourceScheduler(): ResourceBudgetScheduler {
  if (!gSched.__bitterResourceScheduler) {
    gSched.__bitterResourceScheduler = new ResourceBudgetScheduler({
      maxConcurrent: 4,
      maxConcurrentPerWorkspace: 2,
      maxQueuedPerWorkspace: 8,
      maxGlobalQueued: 24,
    });
  }
  return gSched.__bitterResourceScheduler;
}

export function resetSharedResourceSchedulerForTests(
  config?: Partial<ResourceBudgetConfig>
): ResourceBudgetScheduler {
  gSched.__bitterResourceScheduler?.stopAll();
  gSched.__bitterResourceScheduler = new ResourceBudgetScheduler(config ?? {
    maxConcurrent: 4,
    maxConcurrentPerWorkspace: 2,
    maxQueuedPerWorkspace: 8,
    maxGlobalQueued: 24,
  });
  return gSched.__bitterResourceScheduler;
}
