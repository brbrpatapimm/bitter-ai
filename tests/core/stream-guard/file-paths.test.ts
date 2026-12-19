import { test } from "vitest";
import * as hermes from "@/lib/bitter-guards";
import assert from "node:assert/strict";
import { root } from "@/tests/core/helpers/source";

test("verifyResponseFilePaths: accepts real files, rejects phantom paths, ignores placeholders & proposals", () => {
  const cleanDraft = [
    "Inspected `lib/bitter-guards.ts` and `lib/checkpoints.ts`.",
    "Ignore placeholder paths like `src/<module>/foo.ts` and `lib/example.ts`.",
    "Will create lib/future-file.ts in the next step.",
  ].join("\n");
  const okRes = hermes.verifyResponseFilePaths(cleanDraft, root);
  assert.deepEqual(okRes.unverifiedPaths, []);

  const phantomDraft = "Updated `lib/does-not-exist-xyz.ts` alongside `lib/bitter-guards.ts`.";
  const badRes = hermes.verifyResponseFilePaths(phantomDraft, root);
  assert.deepEqual(badRes.unverifiedPaths, ["lib/does-not-exist-xyz.ts"]);
});
