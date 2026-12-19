import type { SweTaskSpec } from "../swebench-types";
import { writeRepoFile } from "../swebench-repo";

export function createApiSignatureTask(): SweTaskSpec {
  return {
    id: "SWE-04-cross-file-refactor",
    category: "Cross-File Refactor",
    title: "Refactor createSession across 8 callers for multi-tenant isolation + backward compatibility",
    prompt: [
      "Run `node --test tests/session-refactor.test.mjs` to see the failing multi-tenant session tests.",
      "Use `find_callers` on `createSession` to locate all 8 caller files across `src/routes/` and `src/services/`.",
      "Update `src/auth/session.mjs` to support object options `{ userId, ttlSec, tenantId }` (while keeping legacy positional `createSession(userId, ttlSec)` working with `tenantId: 'default'`) AND enforce tenant verification in `verifySession(token, expectedTenantId)`. Update ALL 8 callers to propagate `tenantId`. Do NOT edit `tests/session-refactor.test.mjs`.",
    ].join(" "),
    testCommand: ["node", ["--test", "tests/session-refactor.test.mjs"]],
    protectedTestFiles: ["tests/session-refactor.test.mjs"],
    setupRepo: (repoDir) => {
      writeRepoFile(
        repoDir,
        "package.json",
        JSON.stringify({ name: "multi-tenant-sessions", type: "module", private: true }, null, 2)
      );
      writeRepoFile(
        repoDir,
        "src/auth/session.mjs",
        [
          "const store = new Map();",
          "let seq = 0;",
          "",
          "export function createSession(userId, ttlSec = 3600) {",
          "  seq += 1;",
          "  const token = `tok_${seq}_${userId}`;",
          "  const session = {",
          "    token,",
          "    userId,",
          "    expiresAt: Date.now() + ttlSec * 1000,",
          "  };",
          "  store.set(token, session);",
          "  return session;",
          "}",
          "",
          "export function verifySession(token) {",
          "  const session = store.get(token);",
          "  if (!session) return null;",
          "  if (session.expiresAt <= Date.now()) return null;",
          "  return session;",
          "}",
          "",
        ].join("\n")
      );

      const callers: Array<{ file: string; fnName: string; ttl: number }> = [
        { file: "src/routes/login.mjs", fnName: "handleLogin", ttl: 3600 },
        { file: "src/routes/refresh.mjs", fnName: "handleRefresh", ttl: 7200 },
        { file: "src/routes/admin.mjs", fnName: "handleAdminImpersonate", ttl: 900 },
        { file: "src/routes/billing.mjs", fnName: "handleBillingPortal", ttl: 1800 },
        { file: "src/services/webhook.mjs", fnName: "issueWebhookSession", ttl: 600 },
        { file: "src/services/export.mjs", fnName: "issueExportSession", ttl: 1200 },
        { file: "src/services/invite.mjs", fnName: "issueInviteSession", ttl: 86400 },
        { file: "src/services/audit.mjs", fnName: "issueAuditSession", ttl: 300 },
      ];
      for (const c of callers) {
        writeRepoFile(
          repoDir,
          c.file,
          [
            "import { createSession } from '../auth/session.mjs';",
            "",
            `export function ${c.fnName}(ctx) {`,
            `  return createSession(ctx.userId, ${c.ttl});`,
            "}",
            "",
          ].join("\n")
        );
      }

      writeRepoFile(
        repoDir,
        "tests/session-refactor.test.mjs",
        [
          "import test from 'node:test';",
          "import assert from 'node:assert/strict';",
          "import { createSession, verifySession } from '../src/auth/session.mjs';",
          "import { handleLogin } from '../src/routes/login.mjs';",
          "import { handleRefresh } from '../src/routes/refresh.mjs';",
          "import { handleAdminImpersonate } from '../src/routes/admin.mjs';",
          "import { handleBillingPortal } from '../src/routes/billing.mjs';",
          "import { issueWebhookSession } from '../src/services/webhook.mjs';",
          "import { issueExportSession } from '../src/services/export.mjs';",
          "import { issueInviteSession } from '../src/services/invite.mjs';",
          "import { issueAuditSession } from '../src/services/audit.mjs';",
          "",
          "test('legacy positional createSession remains backward compatible with default tenantId', () => {",
          "  const s = createSession('legacy-u1', 120);",
          "  assert.equal(s.userId, 'legacy-u1');",
          "  assert.equal(s.tenantId, 'default');",
          "  assert.equal(verifySession(s.token, 'default')?.userId, 'legacy-u1');",
          "  assert.equal(verifySession(s.token, 'other-tenant'), null);",
          "});",
          "",
          "test('all 8 route and service callers propagate tenantId and enforce isolation', () => {",
          "  const handlers = [",
          "    handleLogin, handleRefresh, handleAdminImpersonate, handleBillingPortal,",
          "    issueWebhookSession, issueExportSession, issueInviteSession, issueAuditSession,",
          "  ];",
          "  for (let i = 0; i < handlers.length; i++) {",
          "    const tenantId = `acme-${i}`;",
          "    const sess = handlers[i]({ userId: `user-${i}`, tenantId });",
          "    assert.equal(sess.userId, `user-${i}`);",
          "    assert.equal(sess.tenantId, tenantId);",
          "    assert.equal(verifySession(sess.token, tenantId)?.tenantId, tenantId);",
          "    assert.equal(verifySession(sess.token, 'wrong-tenant'), null);",
          "  }",
          "});",
          "",
        ].join("\n")
      );
    },
  };
}
