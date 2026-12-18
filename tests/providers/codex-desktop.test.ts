import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  bindCodexDesktopSessionToHub,
  listProvidersHubStatus,
  pollCodexDesktopLoginFlow,
  readCodexCachedModels,
  readCodexDesktopAuthInfo,
  startCodexDesktopLoginFlow,
} from "@/lib/providers-hub";

const tempDirs: string[] = [];
const originalCodexHome = process.env.CODEX_HOME;

function makeTempEnv(): { codexHome: string; dataDir: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-codex-desktop-test-"));
  tempDirs.push(base);
  const codexHome = path.join(base, "codex-home");
  const dataDir = path.join(base, "bitter-data");
  fs.mkdirSync(codexHome, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  process.env.CODEX_HOME = codexHome;
  return { codexHome, dataDir };
}

function makeFakeIdToken(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.sig`;
}

afterEach(() => {
  if (originalCodexHome === undefined) {
    delete process.env.CODEX_HOME;
  } else {
    process.env.CODEX_HOME = originalCodexHome;
  }
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Codex Desktop ChatGPT integration", () => {
  it("reads ChatGPT email and plan from Codex Desktop auth.json JWT without exposing tokens", () => {
    const { codexHome } = makeTempEnv();

    expect(readCodexDesktopAuthInfo(codexHome).signedIn).toBe(false);

    const idToken = makeFakeIdToken({
      email: "dev@example.com",
      name: "Dev User",
      "https://api.openai.com/auth": { chatgpt_plan_type: "plus" },
    });
    fs.writeFileSync(
      path.join(codexHome, "auth.json"),
      JSON.stringify({
        auth_mode: "chatgpt",
        OPENAI_API_KEY: null,
        tokens: { id_token: idToken, access_token: "tok_dummy", refresh_token: "ref_dummy" },
      }),
      "utf8"
    );

    const info = readCodexDesktopAuthInfo(codexHome);
    expect(info.signedIn).toBe(true);
    expect(info.authMode).toBe("chatgpt");
    expect(info.email).toBe("dev@example.com");
    expect(info.planType).toBe("plus");
    expect(info.accountLabel).toBe("dev@example.com · Plus");
  });

  it("extracts only list-visible models from Codex Desktop models_cache.json", () => {
    const { codexHome } = makeTempEnv();
    fs.writeFileSync(
      path.join(codexHome, "models_cache.json"),
      JSON.stringify({
        models: [
          { slug: "gpt-hidden", display_name: "Hidden", visibility: "hide", context_window: 128000 },
          {
            slug: "gpt-6-luna",
            display_name: "GPT-6-Luna",
            visibility: "list",
            context_window: 272000,
            supported_reasoning_levels: ["low", "medium", "high"],
          },
          {
            slug: "gpt-5.6-luna",
            display_name: "GPT-5.6-Luna",
            visibility: "list",
            context_window: 272000,
            supported_reasoning_levels: [],
          },
        ],
      }),
      "utf8"
    );

    const models = readCodexCachedModels(codexHome);
    expect(models).toEqual([
      { id: "gpt-6-luna", label: "GPT-6-Luna", contextWindow: 272000, supportsReasoning: true },
      { id: "gpt-5.6-luna", label: "GPT-5.6-Luna", contextWindow: 272000, supportsReasoning: false },
    ]);
  });

  it("binds immediately when Codex Desktop is signed in and clears stale connected state on logout", () => {
    const { codexHome, dataDir } = makeTempEnv();
    const idToken = makeFakeIdToken({
      email: "codex.user@example.com",
      "https://api.openai.com/auth": { chatgpt_plan_type: "free" },
    });
    const authPath = path.join(codexHome, "auth.json");
    fs.writeFileSync(
      authPath,
      JSON.stringify({
        auth_mode: "chatgpt",
        OPENAI_API_KEY: null,
        tokens: { id_token: idToken, access_token: "tok_live" },
      }),
      "utf8"
    );

    const startRes = startCodexDesktopLoginFlow({
      forceRelogin: false,
      baseDataDir: dataDir,
      codexHomeOverride: codexHome,
    });
    expect(startRes.ok).toBe(true);
    expect(startRes.status).toBe("connected");
    expect(startRes.accountLabel).toBe("codex.user@example.com");

    const connectedItem = listProvidersHubStatus(dataDir).providers.find((p) => p.id === "chatgpt");
    expect(connectedItem?.connected).toBe(true);
    expect(connectedItem?.accountLabel).toBe("codex.user@example.com");

    // Simulate logging out in Codex Desktop (auth.json removed)
    fs.unlinkSync(authPath);

    const loggedOutItem = listProvidersHubStatus(dataDir).providers.find((p) => p.id === "chatgpt");
    expect(loggedOutItem?.connected).toBe(false);
    expect(loggedOutItem?.accountLabel).toBeUndefined();

    // Poll stays waiting while logged out, then connects once auth.json reappears
    expect(pollCodexDesktopLoginFlow({ baseDataDir: dataDir, codexHomeOverride: codexHome }).status).toBe(
      "waiting"
    );

    fs.writeFileSync(
      authPath,
      JSON.stringify({
        auth_mode: "chatgpt",
        OPENAI_API_KEY: null,
        tokens: { id_token: idToken, access_token: "tok_fresh" },
      }),
      "utf8"
    );
    const pollRes = pollCodexDesktopLoginFlow({
      baseDataDir: dataDir,
      codexHomeOverride: codexHome,
    });
    expect(pollRes.status).toBe("connected");
    expect(pollRes.accountLabel).toBe("codex.user@example.com");

    // Also verify bind helper directly
    const bound = bindCodexDesktopSessionToHub(dataDir, codexHome);
    expect(bound.ok).toBe(true);
  });
});
