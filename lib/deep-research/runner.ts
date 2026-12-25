import "server-only";
import path from "path";
import { reportSwallowedError } from "@/lib/metrics/swallowed-errors";
import {
  runWebSearch,
  scrapeWebUrl,
  type VaneSearchSource,
  type WebSearchResult,
} from "@/lib/web-tools";
import {
  buildVaneFollowUpQuestions,
  classifyVaneQuery,
  type VaneFocusSource,
  type VaneOptimizationMode,
} from "@/lib/vane-search";
import type { ResearchSourceEntry } from "@/lib/types";
import {
  buildRecursiveFollowUpQueries,
  buildResearchAngles,
  extractKeywords,
  stripResearchPrefix,
} from "@/lib/deep-research/planner";
import {
  HYBRID_LOCAL_SIGNAL_RE,
  extractHighSignalExcerpts,
  gatherLocalResearchDocs,
  safeDomain,
  scoreResearchCandidate,
  withTimeout,
} from "@/lib/deep-research/scoring";

export interface DeepResearchProgress {
  stage: "planning" | "round1" | "round2" | "local" | "synthesis";
  message: string;
  queriesCount?: number;
  sourcesCount?: number;
}

export interface DeepResearchOptions {
  angles?: string[];
  maxSources?: number;
  mode?: VaneOptimizationMode;
  focusSources?: VaneFocusSource[];
  depth?: 1 | 2;
  localCwd?: string;
  includeLocalDocs?: boolean;
  onProgress?: (progress: DeepResearchProgress) => void;
}

export interface DeepResearchResult {
  ok: boolean;
  topic: string;
  mode: VaneOptimizationMode;
  focusSources: VaneFocusSource[];
  queriesRun: string[];
  sources: ResearchSourceEntry[];
  followUpQuestions: string[];
  evidenceBlock: string;
  durationMs: number;
  depth: number;
  localDocsCount: number;
  error?: string;
}

type ScoredCandidate = WebSearchResult & { domain: string; score: number; round: number };

function pickFocusSourceForAngle(focusSources: VaneFocusSource[], idx: number): VaneSearchSource {
  if (focusSources.length === 1) return focusSources[0];
  if (idx === 0) return focusSources[0] === "web" ? "all" : focusSources[0];
  return focusSources[idx % focusSources.length] || "all";
}

function absorbSearchBatches(
  batches: Array<{ results?: WebSearchResult[] }>,
  state: {
    seenUrl: Set<string>;
    domainCount: Map<string, number>;
    pool: ScoredCandidate[];
    keywords: string[];
    focusSources: VaneFocusSource[];
    roundNum: number;
  }
): void {
  const { seenUrl, domainCount, pool, keywords, focusSources, roundNum } = state;
  for (const batch of batches) {
    for (const item of batch.results || []) {
      if (!item.url || !/^https?:\/\//i.test(item.url)) continue;
      const normUrl = item.url.split("#")[0].replace(/\/+$/, "");
      if (seenUrl.has(normUrl)) continue;
      const domain = safeDomain(normUrl);
      const cnt = domainCount.get(domain) ?? 0;
      if (cnt >= 2) continue;
      seenUrl.add(normUrl);
      domainCount.set(domain, cnt + 1);
      const candidate = { ...item, url: normUrl, domain };
      pool.push({
        ...candidate,
        score: scoreResearchCandidate(candidate, keywords, focusSources),
        round: roundNum,
      });
    }
  }
}

async function assembleResearchEvidence(params: {
  selectedWeb: ScoredCandidate[];
  localDocs: Array<{ relPath: string; title: string; excerpt: string }>;
  keywords: string[];
  mode: VaneOptimizationMode;
  localCwd?: string;
}): Promise<{ sources: ResearchSourceEntry[]; evidenceParts: string[] }> {
  const { selectedWeb, localDocs, keywords, mode, localCwd } = params;
  const scrapeCap = mode === "speed" ? 2 : mode === "balanced" ? 4 : 7;
  const scrapeTimeoutMs = mode === "speed" ? 4500 : mode === "balanced" ? 5500 : 6000;
  const scrapeTargetCount = Math.min(scrapeCap, selectedWeb.length);

  const scrapedList = await Promise.all(
    selectedWeb.slice(0, scrapeTargetCount).map((cand) =>
      withTimeout(scrapeWebUrl(cand.url, "markdown").catch((err) => {
        reportSwallowedError("deep_research", "scrape_candidate", err);
        return null;
      }), scrapeTimeoutMs, null)
    )
  );

  const sources: ResearchSourceEntry[] = [];
  const evidenceParts: string[] = [];

  selectedWeb.forEach((cand, idx) => {
    const num = idx + 1;
    const scraped = idx < scrapeTargetCount ? scrapedList[idx] : null;
    const title = (scraped?.title || cand.title || cand.domain).trim().slice(0, 120);
    const rawScraped = scraped && !scraped.error && scraped.content ? scraped.content : "";
    const bodyText = rawScraped
      ? extractHighSignalExcerpts(rawScraped, keywords, 2200)
      : (cand.snippet || "").trim().slice(0, 650);

    sources.push({
      index: num,
      title,
      url: cand.url,
      domain: cand.domain,
      snippet: (cand.snippet || bodyText.slice(0, 220)).slice(0, 240),
      sourceType: "web",
      round: cand.round,
    });
    evidenceParts.push(
      `[${num}] ${title} (${cand.domain} · Round ${cand.round})\nURL: ${cand.url}\nEvidence:\n${bodyText || "(snippet unavailable)"}`
    );
  });

  localDocs.forEach((doc, idx) => {
    const num = selectedWeb.length + idx + 1;
    sources.push({
      index: num,
      title: doc.title,
      url: `file:///${path.join(localCwd!, doc.relPath).replace(/\\/g, "/")}`,
      domain: `local/${doc.relPath}`,
      snippet: doc.excerpt.slice(0, 220),
      sourceType: "local",
      round: 1,
    });
    evidenceParts.push(
      `[${num}] ${doc.title} (Local Workspace Document)\nPath: ${doc.relPath}\nEvidence:\n${doc.excerpt}`
    );
  });

  return { sources, evidenceParts };
}

function resolveResearchParams(topic: string, opts: DeepResearchOptions) {
  const classification = classifyVaneQuery(topic);
  const mode: VaneOptimizationMode =
    opts.mode ?? (opts.depth === 1 ? "balanced" : classification.mode);
  const focusSources: VaneFocusSource[] =
    Array.isArray(opts.focusSources) && opts.focusSources.length > 0
      ? opts.focusSources
      : classification.sources;
  const cleanTopic =
    stripResearchPrefix(classification.cleanQuery) || classification.cleanQuery || topic.trim();
  const depth: 1 | 2 = opts.depth ?? (mode === "quality" ? 2 : 1);
  const angleLimit = mode === "speed" ? 2 : mode === "balanced" ? 3 : 5;
  const defaultMaxSources = mode === "speed" ? 5 : mode === "balanced" ? 8 : 10;
  const maxSources = Math.min(12, Math.max(4, opts.maxSources ?? defaultMaxSources));
  return { classification, mode, focusSources, cleanTopic, depth, angleLimit, maxSources };
}

async function maybeRunRecursiveRound2(params: {
  depth: 1 | 2;
  startedAt: number;
  cleanTopic: string;
  round1Queries: string[];
  allQueriesRun: string[];
  state: {
    seenUrl: Set<string>;
    domainCount: Map<string, number>;
    pool: ScoredCandidate[];
    keywords: string[];
    focusSources: VaneFocusSource[];
  };
  onProgress?: (progress: DeepResearchProgress) => void;
}): Promise<void> {
  if (params.depth !== 2 || Date.now() - params.startedAt >= 12_000) return;
  const followUps = buildRecursiveFollowUpQueries(
    params.cleanTopic,
    params.round1Queries,
    params.state.pool.slice(0, 8).map((p) => ({ title: p.title || "", snippet: p.snippet || "" }))
  );
  if (followUps.length === 0) return;
  params.allQueriesRun.push(...followUps);
  params.onProgress?.({
    stage: "round2",
    message: `Running ${followUps.length} recursive follow-up queries...`,
    queriesCount: params.allQueriesRun.length,
    sourcesCount: params.state.pool.length,
  });
  const round2Batches = await Promise.all(
    followUps.map((q) => withTimeout(runWebSearch(q, 5), 7000, { query: q, results: [] as WebSearchResult[] }))
  );
  absorbSearchBatches(round2Batches, { ...params.state, roundNum: 2 });
}

export async function runDeepResearch(
  topic: string,
  opts: DeepResearchOptions = {}
): Promise<DeepResearchResult> {
  const startedAt = Date.now();
  const { classification, mode, focusSources, cleanTopic, depth, angleLimit, maxSources } =
    resolveResearchParams(topic, opts);

  if (!cleanTopic) {
    return {
      ok: false, topic: "", mode, focusSources, queriesRun: [], sources: [],
      followUpQuestions: [], evidenceBlock: "", durationMs: 0, depth, localDocsCount: 0,
      error: "Topic is required for deep_research.",
    };
  }

  const keywords = extractKeywords(cleanTopic);
  const round1Queries = buildResearchAngles(classification.cleanQuery || topic, opts.angles).slice(0, angleLimit);

  opts.onProgress?.({
    stage: "planning",
    message: `Vane (${mode}) · ${round1Queries.length} queries · ${focusSources.join(", ")}`,
    queriesCount: round1Queries.length,
  });
  opts.onProgress?.({
    stage: "round1",
    message: `Searching ${round1Queries.length} angles across ${focusSources.join(" + ")}...`,
    queriesCount: round1Queries.length,
  });

  const searchTimeoutMs = mode === "speed" ? 5500 : 8000;
  const round1Batches = await Promise.all(
    round1Queries.map((q, idx) =>
      withTimeout(runWebSearch(q, 6, pickFocusSourceForAngle(focusSources, idx)), searchTimeoutMs, {
        query: q,
        results: [] as WebSearchResult[],
      })
    )
  );

  const state = {
    seenUrl: new Set<string>(),
    domainCount: new Map<string, number>(),
    pool: [] as ScoredCandidate[],
    keywords,
    focusSources,
  };
  absorbSearchBatches(round1Batches, { ...state, roundNum: 1 });
  const allQueriesRun = [...round1Queries];

  await maybeRunRecursiveRound2({
    depth, startedAt, cleanTopic, round1Queries, allQueriesRun, state, onProgress: opts.onProgress,
  });

  const shouldGatherLocal =
    Boolean(opts.localCwd) && (Boolean(opts.includeLocalDocs) || HYBRID_LOCAL_SIGNAL_RE.test(topic));
  const localDocs = shouldGatherLocal && opts.localCwd ? gatherLocalResearchDocs(opts.localCwd, keywords, 3) : [];

  state.pool.sort((a, b) => b.score - a.score);
  const selectedWeb = state.pool.slice(0, maxSources);

  if (selectedWeb.length === 0 && localDocs.length === 0) {
    return {
      ok: false, topic: cleanTopic, mode, focusSources, queriesRun: allQueriesRun, sources: [],
      followUpQuestions: [], evidenceBlock: "", durationMs: Date.now() - startedAt, depth,
      localDocsCount: 0, error: "No live web or local sources returned for this research topic.",
    };
  }

  const { sources, evidenceParts } = await assembleResearchEvidence({
    selectedWeb, localDocs, keywords, mode, localCwd: opts.localCwd,
  });

  opts.onProgress?.({
    stage: "synthesis",
    message: `Analyzed ${sources.length} sources across ${allQueriesRun.length} queries`,
    queriesCount: allQueriesRun.length,
    sourcesCount: sources.length,
  });

  return {
    ok: true,
    topic: cleanTopic,
    mode,
    focusSources,
    queriesRun: allQueriesRun,
    sources,
    followUpQuestions: buildVaneFollowUpQuestions(cleanTopic, focusSources, classification.language),
    evidenceBlock: evidenceParts.join("\n\n---\n\n"),
    durationMs: Date.now() - startedAt,
    depth,
    localDocsCount: localDocs.length,
  };
}
