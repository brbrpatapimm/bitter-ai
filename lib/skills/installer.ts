import "server-only";
import fs from "fs";
import path from "path";
import { parseSkillMarkdown } from "./parser";
import { listAllSkills } from "./scanner";
import {
  getBitterSkillsDir,
  setSkillEnabled,
  slugifySkill,
  type InstalledSkill,
  type SkillSourceKind,
} from "./types";

function resolveInstallTarget(scope?: "global" | "workspace", workspaceCwd?: string) {
  const isWs = scope === "workspace" && Boolean(workspaceCwd) && fs.existsSync(workspaceCwd!);
  const baseDir = isWs ? path.join(workspaceCwd!, ".bitter", "skills") : getBitterSkillsDir();
  const sourceKind: SkillSourceKind = isWs ? "workspace" : "bitter";
  const sourceLabel = isWs ? "Workspace (.bitter)" : "Bitter AI";
  return { baseDir, sourceKind, sourceLabel };
}

export function createManualSkill(params: {
  name: string;
  description: string;
  instructions: string;
  scope?: "global" | "workspace";
  workspaceCwd?: string;
}): InstalledSkill {
  const slug = slugifySkill(params.name);
  const { baseDir, sourceKind, sourceLabel } = resolveInstallTarget(params.scope, params.workspaceCwd);
  const skillDir = path.join(baseDir, slug);
  fs.mkdirSync(skillDir, { recursive: true });

  const mdContent = [
    "---",
    `name: ${params.name.trim()}`,
    `description: ${params.description.trim() || "Custom Bitter AI skill"}`,
    "---",
    "",
    params.instructions.trim(),
    "",
  ].join("\n");

  const mdPath = path.join(skillDir, "SKILL.md");
  const installedAt = new Date().toISOString();
  fs.writeFileSync(mdPath, mdContent, "utf8");
  fs.writeFileSync(path.join(skillDir, ".bitter-skill.json"), JSON.stringify({ installedAt }, null, 2), "utf8");

  return {
    id: `${sourceKind}:${slugifySkill(sourceLabel)}:${slug}`,
    slug,
    name: params.name.trim(),
    description: params.description.trim() || "Custom Bitter AI skill",
    sourceKind,
    sourceLabel,
    installedAt,
    filePath: mdPath,
    enabled: true,
    removable: true,
    content: mdContent,
  };
}

export function deleteInstalledSkill(skillId: string, workspaceCwd?: string): boolean {
  const target = listAllSkills(workspaceCwd).find((s) => s.id === skillId);
  if (!target || !target.removable) return false;

  const skillDir = path.dirname(target.filePath);
  const allowedRoots = [
    path.resolve(getBitterSkillsDir()).toLowerCase(),
    ...(workspaceCwd ? [path.resolve(path.join(workspaceCwd, ".bitter", "skills")).toLowerCase()] : []),
  ];
  const resolvedDir = path.resolve(skillDir).toLowerCase();
  const isInsideAllowed = allowedRoots.some(
    (root) => resolvedDir.startsWith(root + path.sep) && resolvedDir !== root
  );
  if (!isInsideAllowed) return false;

  fs.rmSync(skillDir, { recursive: true, force: true });
  setSkillEnabled(skillId, true);
  return true;
}

async function fetchText(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": "BitterAI-SkillInstaller/1.0",
        Accept: "text/plain, application/vnd.github.v3+json, */*",
      },
      signal: AbortSignal.timeout(12_000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

async function fetchJson<T>(url: string): Promise<T | null> {
  const txt = await fetchText(url);
  if (!txt) return null;
  try {
    return JSON.parse(txt) as T;
  } catch {
    return null;
  }
}

interface ParsedGitHubSource {
  owner: string;
  repo: string;
  branch: string;
  subPath: string;
  isBlob: boolean;
}

function parseGitHubSource(rawInput: string): ParsedGitHubSource | null {
  const blobMatch = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/i.exec(rawInput);
  if (blobMatch) {
    return { owner: blobMatch[1], repo: blobMatch[2].replace(/\.git$/i, ""), branch: blobMatch[3], subPath: blobMatch[4], isBlob: true };
  }
  const treeMatch = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/tree\/([^/]+)\/?(.*)$/i.exec(rawInput);
  if (treeMatch) {
    return { owner: treeMatch[1], repo: treeMatch[2].replace(/\.git$/i, ""), branch: treeMatch[3], subPath: treeMatch[4].replace(/^\/+|\/+$/g, ""), isBlob: false };
  }
  const repoMatch = /^https?:\/\/github\.com\/([^/]+)\/([^/?#]+)(?:\/([^?#]+))?\/?$/i.exec(rawInput);
  if (repoMatch) {
    return {
      owner: repoMatch[1],
      repo: repoMatch[2].replace(/\.git$/i, ""),
      branch: "",
      subPath: (repoMatch[3] || "").replace(/^\/+|\/+$/g, ""),
      isBlob: false,
    };
  }
  const shortMatch = /^([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)(?:\/(.+))?$/.exec(rawInput);
  if (shortMatch) {
    return { owner: shortMatch[1], repo: shortMatch[2].replace(/\.git$/i, ""), branch: "", subPath: (shortMatch[3] || "").replace(/^\/+|\/+$/g, ""), isBlob: false };
  }
  return null;
}

function deriveSlugHintFromPath(filePath: string, fallback: string): string {
  const parts = filePath.split("/").filter(Boolean);
  const last = parts[parts.length - 1];
  if (last?.toLowerCase() === "skill.md") return parts[parts.length - 2] || fallback;
  return last?.replace(/\.md$/i, "") || fallback;
}

type SaveSkillFn = (slugHint: string, markdown: string, originUrl: string) => InstalledSkill;

interface GitTreeEntry {
  path: string;
  type: string;
}

const MAX_MULTI_REPO_SKILLS = 50;
const SKILL_FETCH_CONCURRENCY = 6;
const IGNORED_TREE_SEGMENTS = new Set(["node_modules", ".git", ".changeset", "dist", "build"]);

function isSkillMarkdownTreeEntry(entry: GitTreeEntry): boolean {
  if (entry.type !== "blob" || !entry.path) return false;
  const parts = entry.path.split("/").filter(Boolean);
  if (parts.length === 0) return false;
  if (parts[parts.length - 1].toLowerCase() !== "skill.md") return false;
  return !parts.some((seg) => IGNORED_TREE_SEGMENTS.has(seg.toLowerCase()));
}

function filterSkillPathsForSubPath(skillPaths: string[], subPath: string): string[] {
  const cleanSub = subPath.replace(/^\/+|\/+$/g, "").toLowerCase();
  if (!cleanSub) return skillPaths;

  // 1. Exact directory prefix match (e.g. "skills/productivity" or "skills/productivity/grill-me")
  const prefixMatches = skillPaths.filter((p) => {
    const dir = p.slice(0, Math.max(0, p.lastIndexOf("/"))).toLowerCase();
    return dir === cleanSub || dir.startsWith(`${cleanSub}/`);
  });
  if (prefixMatches.length > 0) return prefixMatches;

  // 2. Nested skill slug / tail-path match (e.g. "grill-me" -> "skills/productivity/grill-me/SKILL.md")
  return skillPaths.filter((p) => {
    const dir = p.slice(0, Math.max(0, p.lastIndexOf("/"))).toLowerCase();
    return dir === cleanSub || dir.endsWith(`/${cleanSub}`);
  });
}

async function downloadSkillPaths(
  src: ParsedGitHubSource,
  branch: string,
  paths: string[],
  saveSkill: SaveSkillFn
): Promise<InstalledSkill[]> {
  const installed: InstalledSkill[] = [];
  const limited = paths.slice(0, MAX_MULTI_REPO_SKILLS);
  for (let i = 0; i < limited.length; i += SKILL_FETCH_CONCURRENCY) {
    const batch = limited.slice(i, i + SKILL_FETCH_CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (filePath) => {
        const md = await fetchText(
          `https://raw.githubusercontent.com/${src.owner}/${src.repo}/${branch}/${filePath}`
        );
        if (!md) return null;
        const dirPath = filePath.includes("/") ? filePath.slice(0, filePath.lastIndexOf("/")) : "";
        const slugHint = deriveSlugHintFromPath(filePath, src.repo);
        const originUrl = dirPath
          ? `https://github.com/${src.owner}/${src.repo}/tree/${branch}/${dirPath}`
          : `https://github.com/${src.owner}/${src.repo}`;
        return saveSkill(slugHint, md, originUrl);
      })
    );
    for (const skill of results) {
      if (skill) installed.push(skill);
    }
  }
  return installed;
}

async function installViaRecursiveTree(
  src: ParsedGitHubSource,
  branchesToTry: string[],
  saveSkill: SaveSkillFn
): Promise<{ matched: InstalledSkill[]; treeAvailable: boolean }> {
  for (const br of branchesToTry) {
    const tree = await fetchJson<{ tree?: GitTreeEntry[] }>(
      `https://api.github.com/repos/${src.owner}/${src.repo}/git/trees/${encodeURIComponent(br)}?recursive=1`
    );
    if (!tree || !Array.isArray(tree.tree)) continue;

    const allSkillPaths = tree.tree
      .filter(isSkillMarkdownTreeEntry)
      .map((e) => e.path)
      .sort((a, b) => a.localeCompare(b));
    const selected = filterSkillPathsForSubPath(allSkillPaths, src.subPath);
    if (selected.length === 0) {
      return { matched: [], treeAvailable: true };
    }
    const matched = await downloadSkillPaths(src, br, selected, saveSkill);
    return { matched, treeAvailable: true };
  }
  return { matched: [], treeAvailable: false };
}

async function installMultiSkillRepo(
  src: ParsedGitHubSource,
  branchesToTry: string[],
  saveSkill: SaveSkillFn
): Promise<{ installed: InstalledSkill[]; treeAvailable: boolean }> {
  const viaTree = await installViaRecursiveTree(src, branchesToTry, saveSkill);
  if (viaTree.matched.length > 0 || viaTree.treeAvailable) {
    return { installed: viaTree.matched, treeAvailable: viaTree.treeAvailable };
  }

  // Fallback to single-level contents API if Git Trees API was unavailable
  const apiPath = src.subPath || "skills";
  const refQuery = src.branch ? `?ref=${encodeURIComponent(src.branch)}` : "";
  const entries = await fetchJson<Array<{ name: string; type: string; path: string }>>(
    `https://api.github.com/repos/${src.owner}/${src.repo}/contents/${apiPath}${refQuery}`
  );
  if (!Array.isArray(entries)) return { installed: [], treeAvailable: false };

  const installed: InstalledSkill[] = [];
  for (const item of entries.slice(0, MAX_MULTI_REPO_SKILLS)) {
    if (item.type !== "dir") continue;
    for (const br of branchesToTry) {
      const md = await fetchText(`https://raw.githubusercontent.com/${src.owner}/${src.repo}/${br}/${item.path}/SKILL.md`);
      if (md) {
        installed.push(saveSkill(item.name, md, `https://github.com/${src.owner}/${src.repo}/tree/${br}/${item.path}`));
        break;
      }
    }
  }
  return { installed, treeAvailable: false };
}

function looksLikeRepoIndexReadme(markdown: string): boolean {
  const head = markdown.trim().slice(0, 2000);
  if (/^---\r?\n[\s\S]*?\r?\n---/.test(head)) return false;
  return (
    /skills\.sh\//i.test(head) ||
    /\b(?:claude|codex|copilot)\s+plugin\s+(?:install|marketplace)/i.test(head) ||
    /\bnpx\s+[a-z0-9@/_.-]+(?:@latest)?\s+(?:install|create|add)\b/i.test(head) ||
    /shields\.io\/badge/i.test(head)
  );
}

async function fetchBranchFile(src: ParsedGitHubSource, branchesToTry: string[], fileName: string): Promise<string | null> {
  const targetPath = src.subPath ? `${src.subPath}/${fileName}` : fileName;
  for (const br of branchesToTry) {
    const md = await fetchText(`https://raw.githubusercontent.com/${src.owner}/${src.repo}/${br}/${targetPath}`);
    if (md) return md;
  }
  return null;
}

export async function installSkillFromGitHub(params: {
  sourceUrl: string;
  scope?: "global" | "workspace";
  workspaceCwd?: string;
}): Promise<{ installed: InstalledSkill[]; error?: string }> {
  const rawInput = params.sourceUrl.trim();
  if (!rawInput) return { installed: [], error: "Please enter a GitHub repository or SKILL.md URL." };

  const { baseDir, sourceKind, sourceLabel } = resolveInstallTarget(params.scope, params.workspaceCwd);
  fs.mkdirSync(baseDir, { recursive: true });

  const saveSkill: SaveSkillFn = (slugHint, markdown, originUrl) => {
    const parsed = parseSkillMarkdown(markdown, slugHint);
    const slug = slugifySkill(slugHint || parsed.name);
    const skillDir = path.join(baseDir, slug);
    fs.mkdirSync(skillDir, { recursive: true });
    const mdPath = path.join(skillDir, "SKILL.md");
    const installedAt = new Date().toISOString();
    fs.writeFileSync(mdPath, markdown, "utf8");
    fs.writeFileSync(path.join(skillDir, ".bitter-skill.json"), JSON.stringify({ sourceUrl: originUrl, installedAt }, null, 2), "utf8");
    return {
      id: `${sourceKind}:${slugifySkill(sourceLabel)}:${slug}`,
      slug,
      name: parsed.name,
      description: parsed.description,
      sourceKind,
      sourceLabel,
      sourceUrl: originUrl,
      installedAt,
      filePath: mdPath,
      enabled: true,
      removable: true,
      content: parsed.body,
    };
  };

  const isDirectRawUrl =
    /^https?:\/\/raw\.githubusercontent\.com\//i.test(rawInput) ||
    (/^https?:\/\/.+/i.test(rawInput) && /\.md$/i.test(rawInput) && !rawInput.includes("github.com/"));
  if (isDirectRawUrl) {
    const md = await fetchText(rawInput);
    if (!md) return { installed: [], error: "Could not download SKILL.md from the provided URL." };
    return { installed: [saveSkill(deriveSlugHintFromPath(rawInput, "custom-skill"), md, rawInput)] };
  }

  const src = parseGitHubSource(rawInput);
  if (!src) {
    return { installed: [], error: "Unsupported URL format. Paste a GitHub repo URL, subfolder URL, or raw SKILL.md URL." };
  }

  if (src.isBlob) {
    const md = await fetchText(`https://raw.githubusercontent.com/${src.owner}/${src.repo}/${src.branch}/${src.subPath}`);
    if (!md) return { installed: [], error: "Could not fetch that file from GitHub." };
    return { installed: [saveSkill(deriveSlugHintFromPath(src.subPath, src.repo), md, rawInput)] };
  }

  const branchesToTry = src.branch ? [src.branch] : ["main", "master"];
  const slugHint = src.subPath ? src.subPath.split("/").filter(Boolean).pop() || src.repo : src.repo;

  const directMd = await fetchBranchFile(src, branchesToTry, "SKILL.md");
  if (directMd) return { installed: [saveSkill(slugHint, directMd, rawInput)] };

  const multi = await installMultiSkillRepo(src, branchesToTry, saveSkill);
  if (multi.installed.length > 0) return { installed: multi.installed };

  if (!src.subPath) {
    const readmeMd = await fetchBranchFile(src, branchesToTry, "README.md");
    if (readmeMd && !looksLikeRepoIndexReadme(readmeMd)) {
      return { installed: [saveSkill(slugHint, readmeMd, rawInput)] };
    }
  }

  return {
    installed: [],
    error: `No SKILL.md found in ${src.owner}/${src.repo}${src.subPath ? `/${src.subPath}` : ""}. Make sure the repository is public and contains a SKILL.md file.`,
  };
}
