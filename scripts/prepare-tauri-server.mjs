import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildDesktopPublicEnv } from "./desktop-public-env.mjs";

const root = process.cwd();
const standaloneDir = path.join(root, ".next", "standalone");
const staticSrc = path.join(root, ".next", "static");
const publicSrc = path.join(root, "public");
const envLocalSrc = path.join(root, ".env.local");
const targetDir = path.join(root, "src-tauri", "resources", "server");
const freellmTargetDir = path.join(root, "src-tauri", "resources", "freellmapi");

if (!fs.existsSync(path.join(standaloneDir, "server.js"))) {
  console.error("Missing .next/standalone/server.js. Run `npm run build` first.");
  process.exit(1);
}

fs.rmSync(targetDir, { recursive: true, force: true });
fs.mkdirSync(targetDir, { recursive: true });

// Copy standalone server
fs.cpSync(standaloneDir, targetDir, { recursive: true, dereference: true });

// Copy static assets
if (fs.existsSync(staticSrc)) {
  const staticDest = path.join(targetDir, ".next", "static");
  fs.mkdirSync(path.dirname(staticDest), { recursive: true });
  fs.cpSync(staticSrc, staticDest, { recursive: true });
}

// Copy public folder if present
if (fs.existsSync(publicSrc)) {
  fs.cpSync(publicSrc, path.join(targetDir, "public"), { recursive: true });
}

// Include only public configuration in the distributable desktop bundle.
for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
  if ((entry.isFile() || entry.isSymbolicLink()) && (entry.name === ".env" || entry.name.startsWith(".env."))) {
    fs.rmSync(path.join(targetDir, entry.name), { force: true });
  }
}
if (fs.existsSync(envLocalSrc)) {
  fs.writeFileSync(path.join(targetDir, ".env.local"), buildDesktopPublicEnv(fs.readFileSync(envLocalSrc, "utf8")));
}

// Bundle node.exe on Windows so Bitter AI.exe runs even without global Node installed
if (process.platform === "win32" && fs.existsSync(process.execPath)) {
  fs.copyFileSync(process.execPath, path.join(targetDir, "node.exe"));
}

console.log(`Prepared standalone server bundle at ${targetDir}`);

// ---------------------------------------------------------------------------
// Bundle embedded FreeLLMAPI server so Bitter AI works 100% standalone on any
// Windows laptop without requiring the user's host PC or a separate Node install.
// ---------------------------------------------------------------------------
function findFreeLlmApiSourceDir() {
  const candidates = [
    process.env.FREELLMAPI_SRC_DIR,
    path.join(os.homedir(), ".gemini", "antigravity", "scratch", "freellmapi"),
  ].filter(Boolean);

  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, "server", "dist", "index.js")) &&
      fs.existsSync(path.join(dir, "server", "package.json"))
    ) {
      return dir;
    }
  }
  return null;
}

function shouldCopyDistFile(srcPath) {
  const base = path.basename(srcPath).toLowerCase();
  if (
    base.endsWith(".d.ts") ||
    base.endsWith(".d.mts") ||
    base.endsWith(".d.cts") ||
    base.endsWith(".map")
  ) {
    return false;
  }
  const normalized = srcPath.replace(/\\/g, "/").toLowerCase();
  if (normalized.includes("/__tests__/")) {
    return false;
  }
  return true;
}

function shouldCopyRuntimeFile(srcPath) {
  const base = path.basename(srcPath).toLowerCase();
  if (
    base.endsWith(".d.ts") ||
    base.endsWith(".d.mts") ||
    base.endsWith(".d.cts") ||
    base.endsWith(".map") ||
    base === "readme.md" ||
    base === "changelog.md" ||
    base === "history.md" ||
    base === "license.md"
  ) {
    return false;
  }
  const normalized = srcPath.replace(/\\/g, "/").toLowerCase();
  if (
    normalized.includes("/__tests__/") ||
    normalized.includes("/test/") ||
    normalized.includes("/tests/") ||
    normalized.includes("/docs/") ||
    normalized.includes("/examples/")
  ) {
    return false;
  }
  // Skip non-Windows sharp/native prebuilts to keep NSIS bundle small
  if (
    normalized.includes("/@img/sharp-") &&
    !normalized.includes("/@img/sharp-win32-x64") &&
    !normalized.includes("/@img/sharp-libvips-win32")
  ) {
    return false;
  }
  return true;
}

function collectProductionPackages(freellmRoot) {
  const serverDir = path.join(freellmRoot, "server");
  const serverPkg = JSON.parse(fs.readFileSync(path.join(serverDir, "package.json"), "utf8"));
  const rootNm = path.join(freellmRoot, "node_modules");
  const serverNm = path.join(serverDir, "node_modules");

  const resolvedMap = new Map(); // pkgName -> sourcePath
  const queue = [];

  const enqueueDeps = (pkgJson) => {
    const depSets = [pkgJson.dependencies, pkgJson.optionalDependencies];
    for (const set of depSets) {
      if (!set || typeof set !== "object") continue;
      for (const depName of Object.keys(set)) {
        if (depName.startsWith("@freellmapi/")) continue;
        // Skip non-Windows optional native prebuilts
        if (
          depName.startsWith("@img/sharp-") &&
          !depName.includes("win32-x64")
        ) {
          continue;
        }
        queue.push(depName);
      }
    }
  };

  enqueueDeps(serverPkg);

  const locatePackage = (pkgName, fromDir) => {
    const searchBases = [];
    if (fromDir) searchBases.push(path.join(fromDir, "node_modules"));
    searchBases.push(serverNm, rootNm);
    for (const base of searchBases) {
      const candidate = path.join(base, ...pkgName.split("/"));
      if (fs.existsSync(path.join(candidate, "package.json"))) {
        return candidate;
      }
    }
    return null;
  };

  while (queue.length > 0) {
    const pkgName = queue.shift();
    if (resolvedMap.has(pkgName)) continue;
    const foundDir = locatePackage(pkgName, null);
    if (!foundDir) continue;
    resolvedMap.set(pkgName, foundDir);

    try {
      const childPkg = JSON.parse(fs.readFileSync(path.join(foundDir, "package.json"), "utf8"));
      enqueueDeps(childPkg);
    } catch {
      // Ignore unreadable package.json
    }
  }

  return resolvedMap;
}

function writeFreeLlmBootScript(destDir) {
  const bootSource = `import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bitterDir = path.join(os.homedir(), ".bitter-ai");
const dataDir = path.join(bitterDir, "freellmapi");
fs.mkdirSync(dataDir, { recursive: true });

const keyFile = path.join(dataDir, ".encryption-key");
let encKey = "";
if (fs.existsSync(keyFile)) {
  const existing = fs.readFileSync(keyFile, "utf8").trim();
  if (/^[0-9a-fA-F]{64}$/.test(existing)) {
    encKey = existing;
  }
}
if (!encKey) {
  encKey = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(keyFile, encKey, { encoding: "utf8", mode: 0o600 });
}

const dbPath = path.join(dataDir, "freeapi.db");
const isFirstInstall = !fs.existsSync(dbPath);
const port = String(process.env.PORT || "3001");
const clientDist = path.join(__dirname, "client-dist");

process.env.NODE_ENV = "production";
process.env.HOST = "127.0.0.1";
process.env.PORT = port;
process.env.FREEAPI_DB_PATH = dbPath;
process.env.ENCRYPTION_KEY = encKey;
if (fs.existsSync(clientDist)) {
  process.env.CLIENT_DIST = clientDist;
}

// On brand-new installs, auto-enable free keyless providers + smartest routing
// so every Bitter AI desktop installation works out-of-the-box with zero manual setup.
if (isFirstInstall && !process.env.FREEAPI_CONFIG_JSON) {
  process.env.FREEAPI_CONFIG_JSON = JSON.stringify({
    keys: [
      { platform: "kilo", label: "Kilo Free" },
      { platform: "ovh", label: "OVH Free" },
      { platform: "aihorde", label: "AI Horde Free" },
      { platform: "parallel", label: "Parallel Search Free" },
      { platform: "keenable", label: "Keenable Search Free" },
    ],
    routing: { strategy: "smartest" },
  });
}

// Boot embedded FreeLLMAPI server
await import("./dist/index.js");

// Publish the auto-generated unified API key & active local port for Bitter AI
const gatewayFile = path.join(bitterDir, "gateway.json");
const writeGatewayFile = async () => {
  try {
    const dbMod = await import("./dist/db/index.js");
    const apiKey = dbMod.getUnifiedApiKey();
    if (!apiKey) return false;
    // Ensure FreeLLMAPI's local /mcp search endpoint is enabled out-of-the-box for Bitter AI
    try {
      if (typeof dbMod.setSetting === "function" && dbMod.getSetting?.("enable_mcp") !== "1") {
        dbMod.setSetting("enable_mcp", "1");
      }
    } catch {
      // Ignore setting write failure
    }
    const payload = {
      baseUrl: \`http://127.0.0.1:\${port}/v1\`,
      dashboardUrl: \`http://127.0.0.1:\${port}\`,
      apiKey,
      port: Number(port),
      managedByBitter: true,
      updatedAt: new Date().toISOString(),
    };
    const tmp = \`\${gatewayFile}.tmp-\${process.pid}\`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, gatewayFile);
    return true;
  } catch {
    return false;
  }
};

// Retry briefly while initDb finishes migrations
for (let i = 0; i < 40; i++) {
  if (await writeGatewayFile()) break;
  await new Promise((r) => setTimeout(r, 250));
}

// Immediately trigger catalog sync (instead of waiting 10s BOOT_DELAY_MS) so
// brand-new installs get the latest working keyless models right away.
try {
  const catalogMod = await import("./dist/services/catalog-sync.js");
  if (typeof catalogMod.syncCatalog === "function") {
    void catalogMod.syncCatalog(true).catch(() => {});
  }
} catch {
  // Best-effort immediate sync; scheduled sync still runs automatically
}
`;
  fs.writeFileSync(path.join(destDir, "boot.mjs"), bootSource, "utf8");
}

function prepareBundledFreeLlmApi() {
  const freellmRoot = findFreeLlmApiSourceDir();
  fs.rmSync(freellmTargetDir, { recursive: true, force: true });

  if (!freellmRoot) {
    console.warn(
      "[prepare-tauri-server] FreeLLMAPI source directory not found; skipping embedded gateway bundle."
    );
    return;
  }

  fs.mkdirSync(freellmTargetDir, { recursive: true });

  // 1. Copy compiled server dist (without .d.ts / .map, preserving runtime folders like dist/docs)
  fs.cpSync(
    path.join(freellmRoot, "server", "dist"),
    path.join(freellmTargetDir, "dist"),
    { recursive: true, filter: shouldCopyDistFile }
  );

  // 2. Copy prebuilt dashboard client/dist if present
  const clientDistSrc = path.join(freellmRoot, "client", "dist");
  if (fs.existsSync(clientDistSrc)) {
    fs.cpSync(clientDistSrc, path.join(freellmTargetDir, "client-dist"), {
      recursive: true,
      filter: shouldCopyRuntimeFile,
    });
  }

  // 3. Minimal ESM package.json
  fs.writeFileSync(
    path.join(freellmTargetDir, "package.json"),
    JSON.stringify(
      {
        name: "@freellmapi/embedded",
        version: "0.2.1",
        private: true,
        type: "module",
      },
      null,
      2
    ),
    "utf8"
  );

  // 4. Copy minimal production node_modules
  const prodPackages = collectProductionPackages(freellmRoot);
  const destNm = path.join(freellmTargetDir, "node_modules");
  fs.mkdirSync(destNm, { recursive: true });

  for (const [pkgName, srcPkgDir] of prodPackages.entries()) {
    const dstPkgDir = path.join(destNm, ...pkgName.split("/"));
    fs.mkdirSync(path.dirname(dstPkgDir), { recursive: true });
    fs.cpSync(srcPkgDir, dstPkgDir, {
      recursive: true,
      dereference: true,
      filter: shouldCopyRuntimeFile,
    });
  }

  // Also check if server/node_modules has nested version overrides (like zod v4 vs root zod v3)
  const serverNm = path.join(freellmRoot, "server", "node_modules");
  if (fs.existsSync(serverNm)) {
    for (const overridePkg of ["zod", "ajv", "json-schema-traverse"]) {
      const overrideSrc = path.join(serverNm, overridePkg);
      if (fs.existsSync(path.join(overrideSrc, "package.json"))) {
        const dstPkgDir = path.join(destNm, overridePkg);
        fs.rmSync(dstPkgDir, { recursive: true, force: true });
        fs.cpSync(overrideSrc, dstPkgDir, {
          recursive: true,
          dereference: true,
          filter: shouldCopyRuntimeFile,
        });
      }
    }
  }

  // 5. Write standalone bootstrap launcher
  writeFreeLlmBootScript(freellmTargetDir);

  console.log(
    `Prepared embedded FreeLLMAPI gateway bundle (${prodPackages.size} runtime packages) at ${freellmTargetDir}`
  );
}

prepareBundledFreeLlmApi();
