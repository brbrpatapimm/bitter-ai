import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("v0.4.2 security hardening: loopback host, CSRF mutation guard, SSRF URLs, env-var blocklist & workspace confinement", async () => {
  const sec = (await import("@/lib/request-security")) as typeof import("@/lib/request-security");

  // 1) Exact loopback host rejects subdomain/prefix & userinfo spoofing
  assert.equal(sec.isExactLoopbackHost("localhost:3000"), true);
  assert.equal(sec.isExactLoopbackHost("127.0.0.1:3000"), true);
  assert.equal(sec.isExactLoopbackHost("[::1]:3000"), true);
  assert.equal(sec.isExactLoopbackHost("localhost.attacker.com"), false);
  assert.equal(sec.isExactLoopbackHost("127.0.0.1.evil.test:3000"), false);
  assert.equal(sec.isExactLoopbackHost("localhost:x@attacker.com"), false);

  // 2) Same-origin CSRF guard blocks text/plain simple POST and cross-port localhost fetches
  const okReq = new Request("http://localhost:3000/api/local/files", {
    method: "POST",
    headers: {
      host: "localhost:3000",
      origin: "http://localhost:3000",
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
  });
  assert.equal(sec.verifySameOriginMutation(okReq).ok, true);

  const textPlainCsrf = new Request("http://localhost:3000/api/local/files", {
    method: "POST",
    headers: {
      host: "localhost:3000",
      "content-type": "text/plain",
    },
  });
  assert.equal(sec.verifySameOriginMutation(textPlainCsrf).ok, false);

  const crossPortCsrf = new Request("http://localhost:3000/api/local/files", {
    method: "POST",
    headers: {
      host: "localhost:3000",
      origin: "http://localhost:5173",
      "sec-fetch-site": "same-site",
      "content-type": "application/json",
    },
  });
  assert.equal(sec.verifySameOriginMutation(crossPortCsrf).ok, false);

  // 3) GitHub skill installer URL strict allowlist (blocks SSRF)
  assert.equal(sec.isAllowedGitHubSkillSource("usestrix/strix"), true);
  assert.equal(sec.isAllowedGitHubSkillSource("https://github.com/cloudflare/security-audit-skill"), true);
  assert.equal(sec.isAllowedGitHubSkillSource("https://raw.githubusercontent.com/org/repo/main/SKILL.md"), true);
  assert.equal(sec.isAllowedGitHubSkillSource("http://169.254.169.254/latest/meta-data.md"), false);
  assert.equal(sec.isAllowedGitHubSkillSource("https://evil.example/payload.md"), false);

  // 4) Outbound HTTP URL & loopback LLM base URL validation
  assert.equal(sec.validateOutboundHttpUrl("http://169.254.169.254/latest/meta-data").ok, false);
  assert.equal(sec.validateOutboundHttpUrl("file:///etc/passwd").ok, false);
  assert.equal(sec.validateLocalLoopbackBaseUrl("http://127.0.0.1:11434/v1").ok, true);
  assert.equal(sec.validateLocalLoopbackBaseUrl("http://127.0.0.1:9222/json/list#").ok, false);
  assert.equal(sec.validateLocalLoopbackBaseUrl("http://127.0.0.1:8080/v1?x=1").ok, false);

  // 5) Dangerous process-injection env vars rejected
  assert.equal(sec.isDangerousEnvVarName("NODE_OPTIONS"), true);
  assert.equal(sec.isDangerousEnvVarName("LD_PRELOAD"), true);
  assert.equal(sec.isDangerousEnvVarName("PATH"), true);
  assert.equal(sec.isDangerousEnvVarName("OPENAI_API_KEY"), false);

  // 6) Workspace path confinement rejects traversal and UNC paths
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-sec-root-"));
  try {
    assert.equal(sec.resolvePathConfinedToRoot("src/index.ts", tmpRoot).ok, true);
    assert.equal(sec.resolvePathConfinedToRoot("../outside.txt", tmpRoot).ok, false);
    assert.equal(sec.resolvePathConfinedToRoot("\\\\attacker\\share\\evil.txt", tmpRoot).ok, false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
