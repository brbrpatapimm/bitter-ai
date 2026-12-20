import os from "node:os";
import path from "node:path";

export const appPort = 3191;
export const fixturePort = 3192;
export const appOrigin = `http://127.0.0.1:${appPort}`;
export const fixtureOrigin = `http://127.0.0.1:${fixturePort}`;
export const userId = "00000000-0000-4000-8000-000000000001";
export const workspaceId = "00000000-0000-4000-8000-000000000002";
export const conversationId = "00000000-0000-4000-8000-000000000003";
export const e2eDataDir = path.join(os.tmpdir(), "bitter-playwright-state");
