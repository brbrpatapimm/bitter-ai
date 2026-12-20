import fs from "node:fs";
import path from "node:path";

export interface FilePathVerificationResult {
  unverifiedPaths: string[];
  checkedCount: number;
}

const PLACEHOLDER_PATH_TOKENS = ["<", ">", "...", "*", "xxx", "foo", "bar", "example"];
const PROPOSED_LINE_PATTERN =
  /\b(will create|new file|create file|save as|would create|proposed|example path)\b/i;

const KNOWN_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".md",
  ".css",
  ".scss",
  ".html",
  ".rs",
  ".toml",
  ".yaml",
  ".yml",
  ".py",
  ".sh",
  ".ps1",
  ".sql",
  ".txt",
  ".env",
]);

function isLikelyFilePathCandidate(raw: string): boolean {
  const token = raw.trim().replace(/^["'`(]+|["'`),:;!?]+$/g, "");
  if (!token || token.length < 3 || token.length > 220) return false;
  if (token.startsWith("http://") || token.startsWith("https://") || token.startsWith("file://")) {
    return false;
  }
  const lower = token.toLowerCase();
  if (PLACEHOLDER_PATH_TOKENS.some((p) => lower.includes(p))) return false;
  if (!token.includes("/") && !token.includes("\\")) return false;
  if (token.startsWith("/") && !/^\/[a-zA-Z0-9._-]+\//.test(token)) return false;

  const ext = path.extname(token).toLowerCase();
  const hasKnownExt = KNOWN_EXTENSIONS.has(ext);
  const looksWindowsAbs = /^[a-zA-Z]:[\\/]/.test(token);
  const looksRelWorkspacePath =
    /^(?:\.\.?[\\/])?(?:app|lib|components|scripts|src|src-tauri|public|docs|tests?|pages|api)[\\/]/.test(
      token
    );

  return hasKnownExt || looksWindowsAbs || looksRelWorkspacePath;
}

function collectLineCandidates(line: string): Set<string> {
  const candidates = new Set<string>();
  for (const match of line.matchAll(/`([^`\r\n]+)`/g)) {
    if (match[1]) candidates.add(match[1]);
  }
  const barePathRe =
    /(?:^|[\s(])((?:[a-zA-Z]:[\\/][^\s`'"()<>]+)|(?:(?:\.\.?[\\/])?(?:[a-zA-Z0-9._-]+[\\/])+[a-zA-Z0-9._-]+\.[a-zA-Z0-9]{1,8}))/g;
  for (const match of line.matchAll(barePathRe)) {
    if (match[1]) candidates.add(match[1]);
  }
  return candidates;
}

function createWorkspaceExistenceChecker(localCwd: string): (relOrAbs: string) => boolean {
  let childDirsCache: string[] | null = null;
  return (relOrAbs: string): boolean => {
    const direct = path.isAbsolute(relOrAbs)
      ? path.normalize(relOrAbs)
      : path.resolve(localCwd, relOrAbs);
    if (fs.existsSync(direct)) return true;
    if (path.isAbsolute(relOrAbs)) return false;

    if (childDirsCache === null) {
      try {
        childDirsCache = fs
          .readdirSync(localCwd, { withFileTypes: true })
          .filter((d) => d.isDirectory() && !d.name.startsWith(".") && d.name !== "node_modules")
          .slice(0, 12)
          .map((d) => path.join(localCwd, d.name));
      } catch {
        childDirsCache = [];
      }
    }
    return childDirsCache.some((subDir) => fs.existsSync(path.resolve(subDir, relOrAbs)));
  };
}

/**
 * Extracts file path references in backticks or explicit path tokens from a draft assistant response
 * and returns any non-placeholder paths that do not exist under localCwd.
 */
export function verifyResponseFilePaths(
  responseText: string,
  localCwd: string
): FilePathVerificationResult {
  if (!responseText.trim() || !localCwd.trim()) {
    return { unverifiedPaths: [], checkedCount: 0 };
  }

  const lines = responseText.split(/\r?\n/);
  const seen = new Set<string>();
  const unverifiedPaths: string[] = [];
  const existsInWorkspaceOrChildRepo = createWorkspaceExistenceChecker(localCwd);
  let inCodeBlock = false;

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (inCodeBlock || PROPOSED_LINE_PATTERN.test(line)) continue;

    for (const candidate of collectLineCandidates(line)) {
      const cleaned = candidate.trim().replace(/^["'`(]+|["'`),:;!?]+$/g, "");
      if (!isLikelyFilePathCandidate(cleaned) || seen.has(cleaned)) continue;
      seen.add(cleaned);
      if (!existsInWorkspaceOrChildRepo(cleaned)) {
        unverifiedPaths.push(cleaned);
      }
    }
  }

  return { unverifiedPaths, checkedCount: seen.size };
}
