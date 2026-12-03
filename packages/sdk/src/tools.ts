import { exec } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface ToolExecutionContext {
  cwd: string;
  signal?: AbortSignal;
}

export interface JsonSchemaObject {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface ToolDefinition<
  TArgs extends Record<string, unknown> = Record<string, unknown>,
> {
  name: string;
  description: string;
  parameters: JsonSchemaObject;
  mutating?: boolean;
  execute(args: TArgs, ctx: ToolExecutionContext): Promise<unknown> | unknown;
}

/**
 * Type-safe helper to define custom agent tools.
 */
export function defineTool<TArgs extends Record<string, unknown> = Record<string, unknown>>(
  spec: ToolDefinition<TArgs>
): ToolDefinition<TArgs> {
  return spec;
}

export interface SecurityActionDescriptor {
  tool: string;
  args: Record<string, unknown>;
  mutating: boolean;
}

export type SecurityPolicy =
  | "always_allow"
  | "read_only"
  | "confirm_mutations"
  | ((action: SecurityActionDescriptor) => boolean | Promise<boolean>);

export async function evaluateSecurityPolicy(
  policy: SecurityPolicy,
  action: SecurityActionDescriptor
): Promise<{ allowed: boolean; reason?: string }> {
  if (typeof policy === "function") {
    const allowed = await policy(action);
    return allowed
      ? { allowed: true }
      : { allowed: false, reason: `Blocked by custom security policy for tool '${action.tool}'.` };
  }

  if (policy === "read_only" && action.mutating) {
    return {
      allowed: false,
      reason: `Tool '${action.tool}' is mutating and blocked under 'read_only' security policy.`,
    };
  }

  if (policy === "confirm_mutations" && action.mutating) {
    return {
      allowed: false,
      reason: `Tool '${action.tool}' requires explicit confirmation under 'confirm_mutations' policy.`,
    };
  }

  return { allowed: true };
}

function resolveWorkspaceSafePath(rawPath: string, workspaceCwd: string): string {
  const root = path.resolve(workspaceCwd);
  const resolved = path.resolve(root, rawPath);
  const rootPrefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  const resolvedLow = resolved.toLowerCase();
  const rootLow = root.toLowerCase();
  const prefixLow = rootPrefix.toLowerCase();

  if (resolvedLow !== rootLow && !resolvedLow.startsWith(prefixLow)) {
    throw new Error(`Path traversal rejected outside workspace: ${rawPath}`);
  }
  return resolved;
}

/**
 * Creates 4 built-in workspace-confined tools (list_files, read_file, write_file, run_command).
 */
export function createWorkspaceTools(cwd: string): ToolDefinition[] {
  const root = path.resolve(cwd);

  const listFilesTool = defineTool<{ path?: string }>({
    name: "list_files",
    description: "List files and directories inside the workspace root.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Optional relative path inside workspace" },
      },
    },
    mutating: false,
    execute: (args) => {
      const target = resolveWorkspaceSafePath(args.path?.trim() || ".", root);
      const entries = fs.readdirSync(target, { withFileTypes: true }).map((entry) => ({
        name: entry.name,
        kind: entry.isDirectory() ? "dir" : "file",
      }));
      return { cwd: target, entries };
    },
  });

  const readFileTool = defineTool<{ path: string }>({
    name: "read_file",
    description: "Read a UTF-8 file inside the workspace.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative file path inside workspace" },
      },
      required: ["path"],
    },
    mutating: false,
    execute: (args) => {
      const target = resolveWorkspaceSafePath(args.path, root);
      const content = fs.readFileSync(target, "utf8");
      return { path: target, content };
    },
  });

  const writeFileTool = defineTool<{ path: string; content: string }>({
    name: "write_file",
    description: "Create or overwrite a UTF-8 file inside the workspace.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative file path inside workspace" },
        content: { type: "string", description: "Full file contents" },
      },
      required: ["path", "content"],
    },
    mutating: true,
    execute: (args) => {
      const target = resolveWorkspaceSafePath(args.path, root);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, args.content, "utf8");
      return { ok: true, path: target, bytes: Buffer.byteLength(args.content, "utf8") };
    },
  });

  const runCommandTool = defineTool<{ command: string }>({
    name: "run_command",
    description: "Execute a shell command inside the workspace directory.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to execute" },
      },
      required: ["command"],
    },
    mutating: true,
    execute: (args, ctx) =>
      new Promise((resolve) => {
        exec(
          args.command,
          {
            cwd: ctx.cwd || root,
            timeout: 20_000,
            maxBuffer: 1024 * 1024,
            signal: ctx.signal,
          },
          (error, stdout, stderr) => {
            const exitCode =
              error && typeof (error as { code?: unknown }).code === "number"
                ? ((error as { code: number }).code ?? 1)
                : error
                  ? 1
                  : 0;
            resolve({
              exitCode,
              stdout: stdout.trim(),
              stderr: stderr.trim(),
            });
          }
        );
      }),
  });

  return [
    listFilesTool as ToolDefinition,
    readFileTool as ToolDefinition,
    writeFileTool as ToolDefinition,
    runCommandTool as ToolDefinition,
  ];
}
