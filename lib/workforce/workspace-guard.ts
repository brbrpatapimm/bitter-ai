import "server-only";
import { NextResponse } from "next/server";
import { isSensitiveHostConfigDir } from "@/lib/request-security";

/** Returns a 403 response when a caller targets a sensitive host configuration directory. */
export function rejectSensitiveWorkspaceRoot(workspaceRoot: string): NextResponse | null {
  if (!workspaceRoot || !isSensitiveHostConfigDir(workspaceRoot)) return null;
  return NextResponse.json(
    { error: "Accessing sensitive host config directories is blocked" },
    { status: 403 }
  );
}
