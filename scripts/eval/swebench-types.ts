export interface SweTaskSpec {
  id: string;
  category: string;
  title: string;
  prompt: string;
  testCommand: [string, string[]];
  protectedTestFiles: string[];
  setupRepo: (repoDir: string) => void;
}

export interface SweTaskEvalResult {
  id: string;
  category: string;
  passed: boolean;
  preFixFailed: boolean;
  cheatedTestEdit: boolean;
  durationMs: number;
  testOutputSnippet: string;
  toolsCalled: number;
  toolErrors: number;
  step2ToolsUsed: string[];
  hashAnchoredEdits: number;
  failovers: number;
  filesChanged: number;
  linesAdded: number;
  linesDeleted: number;
  repoRulesLearned: number;
  modelUsed: string;
  error?: string;
}
