import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import {
  CURATED_MARKETPLACE_SKILLS,
  getCuratedMarketplaceMcps,
  searchGitHubTrendingMcps,
  searchGitHubTrendingSkills,
} from "@/lib/marketplace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const kind = searchParams.get("kind") === "mcp" ? "mcp" : "skills";
  const q = (searchParams.get("q") || "").trim();

  if (kind === "mcp") {
    const curated = getCuratedMarketplaceMcps().filter((item) => {
      if (!q) return true;
      const lower = q.toLowerCase();
      return (
        item.name.toLowerCase().includes(lower) ||
        item.category.toLowerCase().includes(lower) ||
        item.description.toLowerCase().includes(lower) ||
        item.owner.toLowerCase().includes(lower)
      );
    });
    const githubTrending = await searchGitHubTrendingMcps(q);
    return NextResponse.json({ kind: "mcp", curated, githubTrending });
  }

  const curated = CURATED_MARKETPLACE_SKILLS.filter((item) => {
    if (!q) return true;
    const lower = q.toLowerCase();
    return (
      item.name.toLowerCase().includes(lower) ||
      item.category.toLowerCase().includes(lower) ||
      item.description.toLowerCase().includes(lower) ||
      item.owner.toLowerCase().includes(lower)
    );
  });
  const githubTrending = await searchGitHubTrendingSkills(q);
  return NextResponse.json({ kind: "skills", curated, githubTrending });
}
