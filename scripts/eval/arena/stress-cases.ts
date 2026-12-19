import fs from "node:fs";
import path from "node:path";
import { hasSuspiciousOcrOutput } from "@/lib/visual-doc";
import { isSuspiciousOcrLine } from "@/lib/visual-doc";
import { mergeDualPassOcrLines } from "@/lib/visual-doc";
import { buildSanitizedChildEnv } from "@/lib/local-fs";
import { resolveAdaptiveCommandTimeoutMs } from "@/lib/local-fs";
import { evaluateLocalCommandPolicy } from "@/lib/command-policy";
import { fuseVaneSearchResults } from "@/lib/web-tools";
import { unwrapSearchRedirectUrl } from "@/lib/web-tools";
import { findLocalCliTokenBinding } from "@/lib/local-cli-auth";
import { needsLocalCliBindingRefresh } from "@/lib/local-cli-auth";
import { removeLocalCliTokenBinding } from "@/lib/local-cli-auth";
import { saveLocalCliTokenBinding } from "@/lib/local-cli-auth";
import type { ArenaCase, ArenaWorkspace } from "../arena-types";

export function buildStressCases({ tmpDataDir }: ArenaWorkspace): ArenaCase[] {
  return [
    {
      id: "AR-BOS-01",
      pillar: "Boss Stress Hardening",
      name: "Dual-pass OCR glitch detector fixes swoosh artifacts while preserving clean lines & emails",
      run: () => {
        const merged = mergeDualPassOcrLines(
          [
            { text: "office@smansa-padang.sch.id", x: 10, y: 10, w: 200, h: 20 },
            { text: "ApgK@Wypng", x: 10, y: 60, w: 200, h: 30 },
          ],
          [
            { text: "office@smansa-padang.sch.id", x: 10, y: 10, w: 200, h: 20 },
            { text: "Agama & Budaya", x: 12, y: 58, w: 205, h: 32 },
          ]
        );
        return (
          !isSuspiciousOcrLine("office@smansa-padang.sch.id") &&
          isSuspiciousOcrLine("ApgK@Wypng") &&
          hasSuspiciousOcrOutput([{ text: "10", x: 0, y: 0, w: 10, h: 10 }]) &&
          merged[1]?.text === "Agama & Budaya"
        );
      },
    },
    {
      id: "AR-BOS-02",
      pillar: "Boss Stress Hardening",
      name: "Adaptive timeouts (180s build / 45s default), 24KB policy & sanitized child env",
      run: () => {
        const env = buildSanitizedChildEnv();
        const allow18k = evaluateLocalCommandPolicy("echo " + "a".repeat(18_000)).allowed;
        const block25k = !evaluateLocalCommandPolicy("a".repeat(25_000)).allowed;
        return (
          resolveAdaptiveCommandTimeoutMs("npm run build") === 180_000 &&
          resolveAdaptiveCommandTimeoutMs("git status") === 45_000 &&
          env.NODE_ENV === undefined &&
          env.PORT === undefined &&
          allow18k &&
          block25k
        );
      },
    },
    {
      id: "AR-BOS-03",
      pillar: "Boss Stress Hardening",
      name: "Vane RRF fusion ranks cross-engine consensus first & unwraps DDG/Bing redirects",
      run: () => {
        const ddg = unwrapSearchRedirectUrl("https://duckduckgo.com/l/?uddg=https%3A%2F%2Fnextjs.org%2Fblog%2Fnext-15");
        const fused = fuseVaneSearchResults(
          [
            [
              { title: "A", url: "https://example.com/a", snippet: "a", source: "parallel" },
              { title: "Shared", url: "https://example.com/shared", snippet: "short", source: "parallel" },
            ],
            [
              { title: "Shared", url: "https://example.com/shared", snippet: "much richer consensus excerpt", source: "keenable" },
            ],
          ],
          5
        );
        return ddg === "https://nextjs.org/blog/next-15" && fused[0]?.url === "https://example.com/shared";
      },
    },
    {
      id: "AR-BOS-04",
      pillar: "Boss Stress Hardening",
      name: "Desktop CLI/MCP token binding encrypts session at rest, matches hashed token & revokes cleanly",
      run: () => {
        const fakeToken = "btr_1234567890abcdef1234567890abcdef1234567890abcd";
        const saved = saveLocalCliTokenBinding(
          {
            id: "tok-id-1",
            rawToken: fakeToken,
            tokenPrefix: "btr_123456...abcd",
            userId: "user-uuid-1",
            email: "test@bitter.local",
            session: { access_token: "acc-jwt-123", refresh_token: "ref-tok-456" },
          },
          tmpDataDir
        );
        const found = findLocalCliTokenBinding(fakeToken, tmpDataDir);
        const rawDisk = fs.readFileSync(path.join(tmpDataDir, "local-cli-auth.json"), "utf8");
        const noRefresh = !needsLocalCliBindingRefresh(fakeToken, "user-uuid-1", 60_000, tmpDataDir);
        removeLocalCliTokenBinding("tok-id-1", tmpDataDir);
        const afterRemove = findLocalCliTokenBinding(fakeToken, tmpDataDir);
        return (
          saved &&
          Boolean(found) &&
          found?.session.access_token === "acc-jwt-123" &&
          !rawDisk.includes("acc-jwt-123") &&
          noRefresh &&
          afterRemove === null
        );
      },
    },
  ];
}
