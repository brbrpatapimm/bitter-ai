import { expect, test, vi } from "vitest";
import { executeLocalShellCommand } from "@/lib/local-fs";
import { buildDockerSandboxArgs, executeSandboxedCommand } from "@/lib/sandbox-exec";
import { isToolAllowedForTurn } from "@/lib/chat/tool-access";

vi.mock("node:child_process", async (importActual) => ({
  ...await importActual<typeof import("node:child_process")>(),
  execFileSync: vi.fn(() => { throw new Error("Sandbox unavailable"); }),
}));
vi.mock("@/lib/local-fs", async (importActual) => ({
  ...await importActual<typeof import("@/lib/local-fs")>(),
  executeLocalShellCommand: vi.fn(),
}));

test("turn permissions deny tools outside the catalog and enforce local-only privacy", () => {
  const allowed = new Set(["read_file", "web_search"]);
  expect(isToolAllowedForTurn("read_file", allowed, true)).toBe(true);
  expect(isToolAllowedForTurn("write_file", allowed, false)).toBe(false);
  expect(isToolAllowedForTurn("web_search", allowed, true)).toBe(false);
  expect(isToolAllowedForTurn("web_search", allowed, false)).toBe(true);
});

test("a requested sandbox never falls back to executing on the host", async () => {
  const cwd = process.cwd();
  for (const sandbox of ["docker", "wsl", "auto"] as const) {
    const result = await executeSandboxedCommand("node --version", cwd, { sandbox });
    expect(result.exitCode).toBe(127);
    expect(result.backendUsed).not.toBe("local");
  }
  expect(executeLocalShellCommand).not.toHaveBeenCalled();
});

test("the container uses the workspace mount with networking disabled by default", () => {
  const cwd = process.cwd();
  const args = buildDockerSandboxArgs({ cwd, command: "node --version" });
  expect(args).toContain("--network=none");
  expect(args.filter((arg) => arg === "-v")).toHaveLength(1);
  expect(args[args.indexOf("-v") + 1]).toBe(`${cwd}:/workspace`);
});

test.skipIf(process.platform !== "win32")("auto does not treat WSL as an isolated fallback", async () => {
  const childProcess = await import("node:child_process");
  const { detectSandboxCapabilities } = await import("@/lib/sandbox-exec");
  const probe = vi.mocked(childProcess.execFileSync);
  probe.mockImplementation((command) => {
    if (command === "wsl") return "installed" as never;
    throw new Error("Docker unavailable");
  });
  try {
    expect(detectSandboxCapabilities(true).wslAvailable).toBe(true);
    const result = await executeSandboxedCommand("node --version", process.cwd(), { sandbox: "auto" });
    expect(result.backendUsed).toBe("unavailable");
    expect(result.exitCode).toBe(127);
    expect(executeLocalShellCommand).not.toHaveBeenCalled();
  } finally {
    probe.mockImplementation(() => { throw new Error("Sandbox unavailable"); });
    detectSandboxCapabilities(true);
  }
});
