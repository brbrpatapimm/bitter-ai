import fs from "node:fs";
import path from "node:path";

export const root = process.cwd();

export function readChatSource(...files: string[]): string {
  return files.map((file) => fs.readFileSync(path.resolve(root, "lib/chat", file), "utf8")).join("\n");
}
