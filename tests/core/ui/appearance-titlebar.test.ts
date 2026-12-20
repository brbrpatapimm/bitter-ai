import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { root } from "@/tests/core/helpers/source";

test("light-mode-and-top-right-titlebar: ThemeToggle persists appearance, WorkspaceShell boot hydrate once, no drag-region steal", async () => {
  const appStoreSrc =
    fs.readFileSync(path.resolve(root, "lib/appearance-store.ts"), "utf8") +
    "\n" +
    fs.readFileSync(path.resolve(root, "lib/appearance/apply.ts"), "utf8");
  const themeToggleSrc = fs.readFileSync(path.resolve(root, "components/theme-toggle.tsx"), "utf8");
  const shellSrc = fs.readFileSync(path.resolve(root, "components/app/workspace-shell.tsx"), "utf8");
  const titlebarSrc = fs.readFileSync(path.resolve(root, "components/app/shell/titlebar.tsx"), "utf8");
  const modelPreferencesSrc = fs.readFileSync(path.resolve(root, "components/app/shell/use-models-and-preferences.ts"), "utf8");
  const shortcutsSrc = fs.readFileSync(path.resolve(root, "components/app/shell/use-shell-keybinds.ts"), "utf8");
  const shellTitlebarSrc = fs.readFileSync(path.resolve(root, "components/app/shell/shell-titlebar.tsx"), "utf8");
  const settingsAppearanceSrc = fs.readFileSync(path.resolve(root, "components/app/settings/use-appearance-settings.ts"), "utf8");

  assert.ok(
    appStoreSrc.includes("export function toggleLightDarkAppearance(") &&
    appStoreSrc.includes('root.classList.toggle("dark", active.mode === "dark")') &&
    appStoreSrc.includes("root.style.colorScheme = active.mode"),
    "appearance-store must atomically toggle dark class, colorScheme & expose toggleLightDarkAppearance"
  );
  assert.ok(
    themeToggleSrc.includes("toggleLightDarkAppearance(setTheme)") &&
    themeToggleSrc.includes("APPEARANCE_EVENT") &&
    !themeToggleSrc.includes('onClick={() => setTheme('),
    "ThemeToggle must use toggleLightDarkAppearance and listen to APPEARANCE_EVENT"
  );
  assert.ok(
    modelPreferencesSrc.includes("appearanceHydratedRef") &&
    shortcutsSrc.includes("toggleLightDarkAppearance(setTheme)") &&
    shellSrc.includes("useModelsAndPreferences(") &&
    shellSrc.includes("useShellKeybinds(") &&
    shellSrc.includes("<ShellTitlebar") &&
    shellTitlebarSrc.includes("<WorkspaceTitlebar") &&
    titlebarSrc.includes('data-tauri-drag-region="false" className="flex shrink-0 items-center gap-1"'),
    "WorkspaceShell must hydrate appearance once (no [setTheme] snap-back) and protect top-right controls from Tauri drag region"
  );
  assert.ok(
    settingsAppearanceSrc.includes("APPEARANCE_EVENT") &&
    settingsAppearanceSrc.includes("appearanceRef.current = next"),
    "SettingsDialog must sync with APPEARANCE_EVENT and update appearance outside React setState updater"
  );
});
