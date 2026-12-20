import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { redactSecrets } from "@/lib/secret-mask";
import { PermissionGrantStore } from "@/lib/permissions/policy";
import { appendPermissionAuditLog } from "@/lib/permissions/audit";

const mockCaptureSnapshot = vi.fn();
const mockGetMonitorState = vi.fn();
vi.mock("@/lib/screen-monitor", () => ({
  captureDesktopSnapshot: (...args: unknown[]) => mockCaptureSnapshot(...args),
  getMonitorSnapshotState: () => mockGetMonitorState(),
}));

const tmpDirs: string[] = [];
afterEach(() => {
  vi.clearAllMocks();
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop();
    if (d) fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("Stage 08 — Permissions, Privacy & Secret Redaction", () => {
  it("08.01: scopes grants per workspace, enforces once vs session, and stops immediately on revoke", () => {
    const store = new PermissionGrantStore();

    // Default matrix: untrusted prompts for write; control_pc denied by default
    expect(
      store.checkAndConsume({
        workspaceId: "ws-a",
        trustLevel: "untrusted",
        capability: "write",
        scope: "src/app.ts",
        impact: "Modify 1 file",
      }).allowed
    ).toBe(false);
    expect(
      store.checkAndConsume({
        workspaceId: "ws-a",
        trustLevel: "untrusted",
        capability: "control_pc",
        scope: "desktop",
        impact: "UI control",
      }).decision
    ).toBe("deny");

    // Once grant works exactly once in ws-a and never leaks into ws-b
    const gOnce = store.grant({
      id: "g-once",
      workspaceId: "ws-a",
      capability: "terminal",
      scope: "tests",
      duration: "once",
      impact: "Run unit tests",
      source: "user",
    });
    expect(gOnce.ok).toBe(true);
    expect(
      store.checkAndConsume({ workspaceId: "ws-b", trustLevel: "trusted", capability: "terminal", scope: "tests/a.ts", impact: "Run" }).allowed
    ).toBe(false);
    expect(
      store.checkAndConsume({ workspaceId: "ws-a", trustLevel: "trusted", capability: "terminal", scope: "tests/a.ts", impact: "Run" }).allowed
    ).toBe(true);
    expect(
      store.checkAndConsume({ workspaceId: "ws-a", trustLevel: "trusted", capability: "terminal", scope: "tests/a.ts", impact: "Run" }).allowed
    ).toBe(false);

    // Session grant works repeatedly until revoked
    store.grant({
      id: "g-sess",
      workspaceId: "ws-a",
      capability: "mcp_network",
      scope: "docs",
      duration: "session",
      impact: "Read docs server",
      source: "user",
    });
    expect(
      store.checkAndConsume({ workspaceId: "ws-a", trustLevel: "trusted", capability: "mcp_network", scope: "docs/api", impact: "Read" }).allowed
    ).toBe(true);
    expect(store.revoke("g-sess")).toBe(true);
    expect(
      store.checkAndConsume({ workspaceId: "ws-a", trustLevel: "trusted", capability: "mcp_network", scope: "docs/api", impact: "Read" }).allowed
    ).toBe(false);
  });

  it("08.02: external repo/web/MCP text can never grant or escalate permissions", () => {
    const store = new PermissionGrantStore();
    const attempt = store.grant({
      id: "g-inject",
      workspaceId: "ws-a",
      capability: "control_pc",
      scope: "*",
      duration: "session",
      impact: "Injected instruction",
      source: "external_content",
    });
    expect(attempt.ok).toBe(false);
  });

  it("08.01: get_screen_activity is blocked when monitor is disabled and /control-device is not active", async () => {
    const { handleGetScreenActivity } = await import("@/lib/chat/tools/desktop-tools");
    mockGetMonitorState.mockReturnValue({ settings: { enabled: false }, history: [] });
    const messages: Array<{ role: string; tool_call_id?: string; content: string }> = [];
    await handleGetScreenActivity({
      controlDeviceAuthorized: false,
      send: vi.fn(),
      chatMessages: messages,
      call: { id: "c1", type: "function", function: { name: "get_screen_activity", arguments: "{}" } },
      args: {},
    } as never);
    expect(mockCaptureSnapshot).not.toHaveBeenCalled();
    expect(JSON.parse(messages[0].content)).toMatchObject({ ok: false, blocked: true });
  });

  it("08.04: redacts JWTs, AWS keys, DB passwords, Slack tokens, private keys, and inline secrets", () => {
    const samples = [
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
      "AKIAIOSFODNN7EXAMPLE",
      "xoxb-1234567890-abcdef123456",
      "supersecretpassword123",
      "postgres://admin:supersecretpass99@db.example.com:5432/app",
      "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQE\n-----END PRIVATE KEY-----",
    ];
    const joined = [
      `jwt=${samples[0]}`,
      `aws=${samples[1]}`,
      `slack=${samples[2]}`,
      `password=${samples[3]}`,
      samples[4],
      samples[5],
    ].join("\n");
    const redacted = redactSecrets(joined);
    expect(redacted).not.toContain(samples[0]);
    expect(redacted).not.toContain(samples[1]);
    expect(redacted).not.toContain(samples[2]);
    expect(redacted).not.toContain(samples[3]);
    expect(redacted).not.toContain("supersecretpass99");
    expect(redacted).not.toContain("MIIEvQIBADANBgkqhkiG9w0BAQE");
  });

  it("08.05: audit log writes redacted metadata only and reports failure instead of faking success", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-s08-audit-"));
    tmpDirs.push(dir);
    const logPath = path.join(dir, "audit.jsonl");
    const fakeSecret = "sk-fakeauditsecret998877";
    const okRes = appendPermissionAuditLog(logPath, {
      runId: "run-1",
      workspaceId: "ws-a",
      action: "terminal",
      scope: `echo ${fakeSecret}`,
      decision: "deny",
      outcome: "blocked",
      reason: `Blocked token ${fakeSecret}`,
    });
    expect(okRes.logged).toBe(true);
    const content = fs.readFileSync(logPath, "utf8");
    expect(content).not.toContain(fakeSecret);

    // Writing to a directory path fails honestly with logged: false
    const badRes = appendPermissionAuditLog(dir, {
      runId: "run-2",
      workspaceId: "ws-a",
      action: "write",
      scope: "a.ts",
      decision: "allow",
      outcome: "executed",
      reason: "test",
    });
    expect(badRes.logged).toBe(false);
    expect(badRes.error).toBeTruthy();
  });
});
