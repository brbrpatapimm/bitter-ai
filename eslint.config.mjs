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
    ignores: ["packages/**", "src-tauri/**", ".next/**", "next-env.d.ts", "scripts/**", ".agents/**"],
  },
  {
    // Incremental architecture guardrails for newly modularized domains (expand per completed phase)
    files: [
      "lib/workflow/**/*.ts",
      "lib/workflow-orchestrator.ts",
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
    ],
    rules: {
      "max-lines": ["warn", { max: 300, skipBlankLines: true, skipComments: true }],
      "max-depth": ["warn", 4],
      "max-params": ["warn", 5],
      complexity: ["warn", 20],
    },
  },
];

export default eslintConfig;
