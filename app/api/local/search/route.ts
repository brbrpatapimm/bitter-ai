import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { resolveAuth } from "@/lib/auth";
import { getDefaultLocalCwd, isLocalDesktopRuntime, resolveLocalPath } from "@/lib/local-fs";
import { isSensitiveHostConfigDir } from "@/lib/request-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  "target",
  "dist",
  "build",
  ".turbo",
  ".venv",
  "venv",
  "__pycache__",
  ".idea",
  ".vs",
]);

interface SearchEntry {
  path: string;
  name: string;
  kind: "file" | "dir";
}

function collectWorkspacePaths(
  rootDir: string,
  maxScan = 700,
  maxDepth = 4
): SearchEntry[] {
  const results: SearchEntry[] = [];

  const walk = (currentDir: string, depth: number) => {
    if (depth > maxDepth || results.length >= maxScan) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (results.length >= maxScan) break;
      if (entry.name.startsWith(".") && entry.name !== ".env.example" && entry.name !== ".bitter" && entry.name !== ".claude") {
        if (SKIP_DIRS.has(entry.name) || entry.name === ".git" || entry.name === ".next") {
          continue;
        }
      }
      if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;

      const fullPath = path.join(currentDir, entry.name);
      const relPath = path.relative(rootDir, fullPath).replace(/\\/g, "/");
      if (!relPath || relPath.startsWith("..")) continue;

      if (entry.isDirectory()) {
        results.push({ path: `${relPath}/`, name: entry.name, kind: "dir" });
        walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        results.push({ path: relPath, name: entry.name, kind: "file" });
      }
    }
  };

  walk(rootDir, 0);
  return results;
}

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ items: [] });
  }

  const { searchParams } = new URL(request.url);
  const explicitCwd = searchParams.get("cwd")?.trim() || "";
  const query = (searchParams.get("q") || "").trim().toLowerCase().replace(/\\/g, "/");
  if (explicitCwd && !fs.existsSync(explicitCwd)) {
    return NextResponse.json({ error: "Directory not found", items: [] }, { status: 404 });
  }
  const rawCwd = explicitCwd || getDefaultLocalCwd();
  const rootDir = resolveLocalPath(".", rawCwd);

  if (!fs.existsSync(rootDir)) {
    return NextResponse.json({ items: [] });
  }
  if (isSensitiveHostConfigDir(rootDir)) {
    return NextResponse.json(
      { error: "Searching sensitive host config directories is blocked", items: [] },
      { status: 403 }
    );
  }

  const all = collectWorkspacePaths(rootDir);

  if (!query) {
    return NextResponse.json({ items: all.slice(0, 24) });
  }

  const scored = all
    .map((item) => {
      const lowerPath = item.path.toLowerCase();
      const lowerName = item.name.toLowerCase();
      let score = -1;
      if (lowerName === query) score = 100;
      else if (lowerName.startsWith(query)) score = 85;
      else if (lowerPath.startsWith(query)) score = 75;
      else if (lowerName.includes(query)) score = 60;
      else if (lowerPath.includes(query)) score = 40;
      return { item, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.item.path.length - b.item.path.length)
    .slice(0, 24)
    .map((x) => x.item);

  return NextResponse.json({ items: scored });
}
