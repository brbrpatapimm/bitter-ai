import "server-only";
import fs from "node:fs";

/** Strips a leading UTF-8 BOM so JSON files written by Windows tools parse cleanly. */
export function stripUtf8Bom(text: string): string {
  return text.replace(/^\uFEFF/, "");
}

/** Reads and parses a UTF-8 JSON file, stripping an optional leading BOM. */
export function readJsonFileSync<T = unknown>(filePath: string): T {
  return JSON.parse(stripUtf8Bom(fs.readFileSync(filePath, "utf8"))) as T;
}
