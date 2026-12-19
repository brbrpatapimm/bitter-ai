export interface ArenaCase {
  id: string;
  pillar:
  | "Intent Routing"
  | "Guardrails & State"
  | "ACP & Stream Bridge"
  | "FTS5 Episodic Memory"
  | "Self-Learning & Skills"
  | "Boss Stress Hardening";
  name: string;
  run: () => boolean | Promise<boolean>;
}

export interface ArenaCaseResult {
  id: string;
  pillar: ArenaCase["pillar"];
  name: string;
  passed: boolean;
  durationMs: number;
  error?: string;
}

export interface ArenaWorkspace {
  tmpDataDir: string;
  tmpSkillsDir: string;
}

export interface ArenaRunResult {
  results: ArenaCaseResult[];
  byPillar: Map<ArenaCase["pillar"], { pass: number; total: number }>;
}
