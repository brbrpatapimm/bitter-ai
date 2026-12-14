import { NextResponse } from "next/server";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";

const exportSvgSchema = z.object({
  fileName: z.string().min(1).max(120),
  svgContent: z.string().min(10).max(2_000_000),
});

function sanitizeSvgFileName(raw: string): string {
  const base = raw
    .replace(/\.svg$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return `${base || "bitter-flow"}.svg`;
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  const parsed = exportSvgSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid SVG export payload" }, { status: 400 });
  }

  const trimmedSvg = parsed.data.svgContent.trim();
  if (!trimmedSvg.startsWith("<svg") || !trimmedSvg.includes("</svg>")) {
    return NextResponse.json({ error: "Content must be a valid SVG document" }, { status: 400 });
  }

  const downloadsDir = path.join(os.homedir(), "Downloads");
  fs.mkdirSync(downloadsDir, { recursive: true });

  const cleanName = sanitizeSvgFileName(parsed.data.fileName);
  const stem = cleanName.replace(/\.svg$/i, "");
  let targetPath = path.join(downloadsDir, cleanName);
  let suffix = 2;
  while (fs.existsSync(targetPath) && suffix <= 99) {
    targetPath = path.join(downloadsDir, `${stem}-${suffix}.svg`);
    suffix += 1;
  }

  fs.writeFileSync(targetPath, trimmedSvg, "utf8");

  return NextResponse.json({
    ok: true,
    fileName: path.basename(targetPath),
    savedPath: targetPath,
  });
}
