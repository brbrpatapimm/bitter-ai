import "server-only";
import { tokenizeCommand } from "@/lib/command-policy";
import { normalizeWorkspacePath } from "@/lib/workspace-files";

export function executeWorkspaceCommand(
  workspaceName: string,
  command: string,
  files: Array<{ path: string; content: string }>
): { output: string; exitCode: number } {
  const tokens = tokenizeCommand(command);
  const bin = tokens[0]?.toLowerCase() ?? "";
  const args = tokens.slice(1);

  switch (bin) {
    case "help":
      return {
        output:
          "Available commands: ls, cat <file>, head <file>, tail <file>, wc <file>, grep <pattern> [file], find [pattern], echo <text>, pwd",
        exitCode: 0,
      };
    case "pwd":
      return { output: `/workspace/${workspaceName}`, exitCode: 0 };
    case "echo":
      return { output: args.join(" "), exitCode: 0 };
    case "ls":
    case "find": {
      const pattern = args[0]?.toLowerCase();
      const matched = pattern
        ? files.filter((f) => f.path.toLowerCase().includes(pattern))
        : files;
      return {
        output: matched.length ? matched.map((f) => f.path).join("\n") : "(empty)",
        exitCode: 0,
      };
    }
    case "cat":
    case "head":
    case "tail":
    case "wc": {
      if (!args[0]) return { output: `${bin}: file path required`, exitCode: 1 };
      let targetPath = "";
      try {
        targetPath = normalizeWorkspacePath(args[0]);
      } catch {
        return { output: `${bin}: invalid path`, exitCode: 1 };
      }
      const file = files.find((f) => f.path === targetPath);
      if (!file) return { output: `${bin}: ${targetPath}: file not found`, exitCode: 1 };
      const lines = file.content.split(/\r?\n/);
      if (bin === "cat") return { output: file.content, exitCode: 0 };
      if (bin === "head") return { output: lines.slice(0, 20).join("\n"), exitCode: 0 };
      if (bin === "tail") return { output: lines.slice(-20).join("\n"), exitCode: 0 };
      const words = file.content.trim() ? file.content.trim().split(/\s+/).length : 0;
      return {
        output: `${lines.length} lines  ${words} words  ${file.content.length} chars  ${targetPath}`,
        exitCode: 0,
      };
    }
    case "grep": {
      const query = args[0];
      if (!query) return { output: "grep: search pattern required", exitCode: 1 };
      const targetFilter = args[1] ? args[1].replace(/^\/+/, "") : null;
      const hits: string[] = [];
      for (const file of files) {
        if (targetFilter && file.path !== targetFilter) continue;
        file.content.split(/\r?\n/).forEach((line, idx) => {
          if (line.includes(query)) {
            hits.push(`${file.path}:${idx + 1}: ${line}`);
          }
        });
      }
      return {
        output: hits.length ? hits.slice(0, 60).join("\n") : "(no matches)",
        exitCode: hits.length ? 0 : 1,
      };
    }
    case "node":
      return {
        output:
          "node execution is disabled in cloud sandbox mode for security; use local desktop terminal mode instead.",
        exitCode: 126,
      };
    default:
      return { output: `${bin}: unsupported command`, exitCode: 127 };
  }
}
