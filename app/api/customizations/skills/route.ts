import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { isAllowedGitHubSkillSource, isSensitiveHostConfigDir, isUncPath } from "@/lib/request-security";
import {
  createManualSkill,
  deleteInstalledSkill,
  installSkillFromGitHub,
  listAllSkills,
  setSkillsEnabledBatch,
} from "@/lib/skills-store";
import {
  approveAndEnableSkillCandidate,
  evaluateSkillCandidate,
  rollbackSkillVersion,
} from "@/lib/skills/lifecycle";
import {
  deleteSkillCandidateDir,
  listSkillCandidates,
  promoteSkillCandidateDir,
} from "@/lib/skills/candidates";
import {
  archiveUnusefulSkills,
  getSkillHealthMaintenanceReport,
  listArchivedSkills,
  restoreArchivedSkill,
} from "@/lib/skills/maintenance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("install_github"),
    url: z.string().min(1).max(2000),
    scope: z.enum(["global", "workspace"]).optional(),
    cwd: z.string().optional(),
  }),
  z.object({
    action: z.literal("create"),
    name: z.string().min(1).max(120),
    description: z.string().max(400).optional().default(""),
    instructions: z.string().min(1).max(120_000),
    scope: z.enum(["global", "workspace"]).optional(),
    cwd: z.string().optional(),
  }),
  z.object({
    action: z.literal("evaluate_candidate"),
    slug: z.string().min(1).max(120),
    cases: z
      .array(
        z.object({
          id: z.string().min(1),
          kind: z.enum(["relevant", "near_miss"]),
          prompt: z.string().min(1),
          baselineToolCalls: z.number().int().min(0),
          baselineVerified: z.boolean(),
          withSkillToolCalls: z.number().int().min(0),
          withSkillVerified: z.boolean(),
        })
      )
      .min(1),
    cwd: z.string().optional(),
  }),
  z.object({
    action: z.literal("promote_candidate"),
    slug: z.string().min(1).max(120),
    userApproved: z.boolean(),
    cwd: z.string().optional(),
  }),
  z.object({
    action: z.literal("delete_candidate"),
    slug: z.string().min(1).max(120),
    cwd: z.string().optional(),
  }),
  z.object({
    action: z.literal("rollback_skill"),
    slug: z.string().min(1).max(120),
    targetVersion: z.number().int().min(1).optional(),
    cwd: z.string().optional(),
  }),
  z.object({
    action: z.literal("archive_unused"),
    maxIdleDays: z.number().int().min(1).max(365).optional(),
    dryRun: z.boolean().optional(),
    cwd: z.string().optional(),
  }),
  z.object({
    action: z.literal("restore_archived"),
    slug: z.string().min(1).max(120),
    cwd: z.string().optional(),
  }),
]);

const patchSchema = z.union([
  z.object({
    id: z.string().min(1),
    enabled: z.boolean(),
    cwd: z.string().optional(),
  }),
  z.object({
    updates: z
      .array(
        z.object({
          id: z.string().min(1),
          enabled: z.boolean(),
        })
      )
      .min(1)
      .max(200),
    cwd: z.string().optional(),
  }),
]);

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }
  const { searchParams } = new URL(request.url);
  if (searchParams.get("candidates") === "1") {
    return NextResponse.json({ candidates: listSkillCandidates() });
  }
  if (searchParams.get("health") === "1") {
    return NextResponse.json({
      ...getSkillHealthMaintenanceReport(),
      archived: listArchivedSkills(),
    });
  }
  if (searchParams.get("archived") === "1") {
    return NextResponse.json({ archived: listArchivedSkills() });
  }
  const cwd = searchParams.get("cwd") || undefined;
  const skills = listAllSkills(cwd);
  return NextResponse.json({ skills, candidates: listSkillCandidates() });
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid skill request", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  if (parsed.data.cwd && (isUncPath(parsed.data.cwd) || isSensitiveHostConfigDir(parsed.data.cwd))) {
    return NextResponse.json({ error: "Workspace directory is not allowed" }, { status: 400 });
  }

  if (parsed.data.action === "install_github") {
    if (!isAllowedGitHubSkillSource(parsed.data.url)) {
      return NextResponse.json(
        { error: "Only https://github.com, https://raw.githubusercontent.com, or owner/repo shorthand is allowed." },
        { status: 400 }
      );
    }
    const res = await installSkillFromGitHub({
      sourceUrl: parsed.data.url,
      scope: parsed.data.scope,
      workspaceCwd: parsed.data.cwd,
    });
    if (res.error || res.installed.length === 0) {
      return NextResponse.json(
        { error: res.error || "Failed to install skill from GitHub" },
        { status: 400 }
      );
    }
    return NextResponse.json({
      installed: res.installed,
      skills: listAllSkills(parsed.data.cwd),
    });
  }

  if (parsed.data.action === "evaluate_candidate") {
    const evalRes = evaluateSkillCandidate({
      slug: parsed.data.slug,
      cases: parsed.data.cases,
    });
    return NextResponse.json(evalRes, { status: evalRes.ok ? 200 : 422 });
  }

  if (parsed.data.action === "promote_candidate") {
    if (!parsed.data.userApproved) {
      return NextResponse.json({ ok: false, error: "Explicit user approval is required." }, { status: 400 });
    }
    const dirRes = promoteSkillCandidateDir(parsed.data.slug);
    const promRes = approveAndEnableSkillCandidate({
      slug: parsed.data.slug,
      userApproved: parsed.data.userApproved,
    });
    if (dirRes.ok || promRes.ok) {
      return NextResponse.json({
        ok: true,
        slug: parsed.data.slug,
        skills: listAllSkills(parsed.data.cwd),
        candidates: listSkillCandidates(),
      });
    }
    return NextResponse.json(
      { ok: false, error: dirRes.error || promRes.error || "Failed to promote candidate." },
      { status: 400 }
    );
  }

  if (parsed.data.action === "delete_candidate") {
    const delRes = deleteSkillCandidateDir(parsed.data.slug);
    return NextResponse.json(
      {
        ...delRes,
        candidates: listSkillCandidates(),
      },
      { status: delRes.ok ? 200 : 400 }
    );
  }

  if (parsed.data.action === "rollback_skill") {
    const rbRes = rollbackSkillVersion({
      slug: parsed.data.slug,
      targetVersion: parsed.data.targetVersion,
    });
    return NextResponse.json(rbRes, { status: rbRes.ok ? 200 : 400 });
  }

  if (parsed.data.action === "archive_unused") {
    const res = archiveUnusefulSkills({
      maxIdleDays: parsed.data.maxIdleDays,
      dryRun: parsed.data.dryRun,
    });
    return NextResponse.json({
      ok: true,
      ...res,
      archivedList: listArchivedSkills(),
    });
  }

  if (parsed.data.action === "restore_archived") {
    const res = restoreArchivedSkill(parsed.data.slug);
    return NextResponse.json(
      { ...res, archivedList: listArchivedSkills() },
      { status: res.ok ? 200 : 400 }
    );
  }

  const created = createManualSkill({
    name: parsed.data.name,
    description: parsed.data.description,
    instructions: parsed.data.instructions,
    scope: parsed.data.scope,
    workspaceCwd: parsed.data.cwd,
  });
  return NextResponse.json({
    created,
    skills: listAllSkills(parsed.data.cwd),
  });
}

export async function PATCH(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
  }

  const updates =
    "updates" in parsed.data
      ? parsed.data.updates
      : [{ id: parsed.data.id, enabled: parsed.data.enabled }];
  setSkillsEnabledBatch(updates);
  return NextResponse.json({
    ok: true,
    skills: listAllSkills(parsed.data.cwd),
  });
}

export async function DELETE(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id") || "";
  const cwd = searchParams.get("cwd") || undefined;
  if (!id) {
    return NextResponse.json({ error: "Missing skill id" }, { status: 400 });
  }

  const removed = deleteInstalledSkill(id, cwd);
  if (!removed) {
    return NextResponse.json(
      { error: "Cannot delete external or missing skill (disable it instead)." },
      { status: 400 }
    );
  }

  return NextResponse.json({ ok: true, skills: listAllSkills(cwd) });
}
