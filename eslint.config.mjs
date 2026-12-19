import { dirname } from "path";
import { fileURLToPath } from "url";
import { FlatCompat } from "@eslint/eslintrc";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

const eslintConfig = [
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    ignores: [
      "packages/**",
      "src-tauri/**",
      ".next/**",
      "next-env.d.ts",
      "scripts/**/*",
      "!scripts/eval",
      "!scripts/eval/**/*",
      "!scripts/verify-core.ts",
      "!scripts/eval-arena.ts",
      "!scripts/eval-swebench.ts",
      ".agents/**",
      "test-results/**",
    ],
  },
  {
    // Incremental architecture guardrails for newly modularized domains (expand per completed phase)
    files: [
      "lib/workflow/**/*.ts",
      "lib/workflow-orchestrator.ts",
      "components/app/chat/**/*.{ts,tsx}",
      "app/api/chat/route.ts",
      "lib/chat/**/*.ts",
      "components/app/chat-pane.tsx",
      "components/app/shell/**/*.{ts,tsx}",
      "components/app/workspace-shell.tsx",
      "components/app/model-selector/**/*.{ts,tsx}",
      "components/app/settings/**/*.{ts,tsx}",
      "components/app/settings-dialog.tsx",
      "lib/lsp-types.ts",
      "lib/providers/**/*.ts",
      "lib/providers-hub.ts",
      "lib/browser/**/*.ts",
      "lib/browser-cdp.ts",
      "lib/automation/**/*.ts",
      "lib/app-automation.ts",
      "lib/code-graph/**/*.ts",
      "lib/code-graph.ts",
      "scripts/verify-core.ts",
      "scripts/eval-arena.ts",
      "scripts/eval-swebench.ts",
      "scripts/eval/**/*.ts",
    ],
    ignores: ["lib/chat/tool-definitions.ts"],
    rules: {
      "max-lines": ["warn", { max: 300, skipBlankLines: true, skipComments: true }],
      "max-depth": ["warn", 4],
      "max-params": ["warn", 5],
      complexity: ["warn", 20],
    },
  },
  {
    files: ["tests/core/**/*.ts"],
    rules: {
      "max-lines": ["warn", { max: 300, skipBlankLines: true, skipComments: true }],
    },
  },
];

export default eslintConfig;
