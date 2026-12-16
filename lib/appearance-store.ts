"use client";

export interface AppearanceThemePreset {
  id: string;
  name: string;
  mode: "dark" | "light";
  isCustom?: boolean;
  /** 4 swatch strips: [background, surface, accent, text] */
  swatches: [string, string, string, string];
  vars: {
    background: string;
    card: string;
    sidebar: string;
    secondary: string;
    muted: string;
    accent: string;
    primary: string;
    primaryForeground: string;
    foreground: string;
    textSecondary: string;
    mutedForeground: string;
    border: string;
    ring: string;
  };
}

export interface AppFontPreset {
  id: string;
  name: string;
  stack: string;
}

export interface AppearanceSettings {
  themeId: string;
  interfaceGrid: boolean;
  fontId: string;
  customThemes: AppearanceThemePreset[];
}

export const APPEARANCE_STORAGE_KEY = "bitter_appearance_v1";
export const APPEARANCE_EVENT = "bitter:appearance-changed";

export const BUILTIN_THEME_PRESETS: readonly AppearanceThemePreset[] = [
  {
    id: "dark",
    name: "Dark",
    mode: "dark",
    swatches: ["#141415", "#1c1c1e", "#2b2b2f", "#ededed"],
    vars: {
      background: "#141415",
      card: "#19191b",
      sidebar: "#0f0f10",
      secondary: "#232325",
      muted: "#1d1d20",
      accent: "#232325",
      primary: "#ededed",
      primaryForeground: "#141415",
      foreground: "#ededed",
      textSecondary: "#a1a1a6",
      mutedForeground: "#9c9ca4",
      border: "#262626",
      ring: "#8e8e96",
    },
  },
  {
    id: "blue",
    name: "Blue",
    mode: "dark",
    swatches: ["#0d1424", "#15223b", "#60a5fa", "#dbeafe"],
    vars: {
      background: "#0d1424",
      card: "#121c30",
      sidebar: "#090f1c",
      secondary: "#1a2842",
      muted: "#152036",
      accent: "#1e3252",
      primary: "#60a5fa",
      primaryForeground: "#090f1c",
      foreground: "#eef4ff",
      textSecondary: "#9eb4d4",
      mutedForeground: "#7d93b5",
      border: "rgba(148, 184, 240, 0.12)",
      ring: "rgba(96, 165, 250, 0.42)",
    },
  },
  {
    id: "purple",
    name: "Purple",
    mode: "dark",
    swatches: ["#141021", "#201936", "#a78bfa", "#ede9fe"],
    vars: {
      background: "#141021",
      card: "#1a152b",
      sidebar: "#0f0c1a",
      secondary: "#261f3f",
      muted: "#1f1933",
      accent: "#2e254d",
      primary: "#a78bfa",
      primaryForeground: "#110d1f",
      foreground: "#f2eeff",
      textSecondary: "#afa4cc",
      mutedForeground: "#8c80ad",
      border: "rgba(182, 162, 245, 0.12)",
      ring: "rgba(167, 139, 250, 0.42)",
    },
  },
  {
    id: "red",
    name: "Red",
    mode: "dark",
    swatches: ["#1b1012", "#2b181b", "#f87171", "#fee2e2"],
    vars: {
      background: "#1b1012",
      card: "#231517",
      sidebar: "#140b0d",
      secondary: "#331d21",
      muted: "#29171a",
      accent: "#3d2227",
      primary: "#f87171",
      primaryForeground: "#1a0b0d",
      foreground: "#fff0f0",
      textSecondary: "#cfa4a8",
      mutedForeground: "#a87e83",
      border: "rgba(248, 138, 138, 0.12)",
      ring: "rgba(248, 113, 113, 0.4)",
    },
  },
  {
    id: "orange",
    name: "Orange",
    mode: "dark",
    swatches: ["#1b140d", "#2c2015", "#fb923c", "#ffedd5"],
    vars: {
      background: "#1b140d",
      card: "#221910",
      sidebar: "#140f09",
      secondary: "#322417",
      muted: "#281d12",
      accent: "#3d2c1b",
      primary: "#fb923c",
      primaryForeground: "#1a1108",
      foreground: "#fff5eb",
      textSecondary: "#ccb299",
      mutedForeground: "#a68c74",
      border: "rgba(251, 168, 96, 0.12)",
      ring: "rgba(251, 146, 60, 0.4)",
    },
  },
  {
    id: "pink",
    name: "Pink",
    mode: "dark",
    swatches: ["#1c1118", "#2d1a26", "#f472b6", "#fce7f3"],
    vars: {
      background: "#1c1118",
      card: "#24161f",
      sidebar: "#150c12",
      secondary: "#34202d",
      muted: "#2a1924",
      accent: "#402637",
      primary: "#f472b6",
      primaryForeground: "#1c0d16",
      foreground: "#fff0f8",
      textSecondary: "#cfa4be",
      mutedForeground: "#a87f97",
      border: "rgba(244, 134, 194, 0.12)",
      ring: "rgba(244, 114, 182, 0.4)",
    },
  },
  {
    id: "sakura",
    name: "Sakura",
    mode: "light",
    swatches: ["#fdf2f6", "#ffffff", "#db5483", "#2d1720"],
    vars: {
      background: "#fdf2f6",
      card: "#ffffff",
      sidebar: "#f8e6ed",
      secondary: "#f4dbe4",
      muted: "#f7e5ec",
      accent: "#efd0db",
      primary: "#c93f70",
      primaryForeground: "#ffffff",
      foreground: "#2d1720",
      textSecondary: "#6b4756",
      mutedForeground: "#8a6273",
      border: "rgba(120, 44, 74, 0.12)",
      ring: "rgba(201, 63, 112, 0.35)",
    },
  },
  {
    id: "green",
    name: "Green",
    mode: "dark",
    swatches: ["#0d1912", "#15291e", "#4ade80", "#dcfce7"],
    vars: {
      background: "#0d1912",
      card: "#122118",
      sidebar: "#09120d",
      secondary: "#1a3023",
      muted: "#15261c",
      accent: "#203b2b",
      primary: "#4ade80",
      primaryForeground: "#08140d",
      foreground: "#ecfdf3",
      textSecondary: "#9ec4ac",
      mutedForeground: "#7aa188",
      border: "rgba(116, 226, 156, 0.12)",
      ring: "rgba(74, 222, 128, 0.38)",
    },
  },
  {
    id: "teal",
    name: "Teal",
    mode: "dark",
    swatches: ["#0d1919", "#152a2a", "#2dd4bf", "#ccfbf1"],
    vars: {
      background: "#0d1919",
      card: "#122222",
      sidebar: "#091212",
      secondary: "#1a3232",
      muted: "#152727",
      accent: "#203d3d",
      primary: "#2dd4bf",
      primaryForeground: "#081414",
      foreground: "#ecfefc",
      textSecondary: "#9bc4c2",
      mutedForeground: "#78a19e",
      border: "rgba(92, 218, 204, 0.12)",
      ring: "rgba(45, 212, 191, 0.38)",
    },
  },
  {
    id: "cyan",
    name: "Cyan",
    mode: "dark",
    swatches: ["#0c1820", "#142733", "#38bdf8", "#e0f2fe"],
    vars: {
      background: "#0c1820",
      card: "#11202b",
      sidebar: "#081117",
      secondary: "#192f3e",
      muted: "#142632",
      accent: "#1e3a4c",
      primary: "#38bdf8",
      primaryForeground: "#07131a",
      foreground: "#edf8ff",
      textSecondary: "#9abdd1",
      mutedForeground: "#789bb0",
      border: "rgba(96, 196, 245, 0.12)",
      ring: "rgba(56, 189, 248, 0.4)",
    },
  },
  {
    id: "yellow",
    name: "Yellow",
    mode: "dark",
    swatches: ["#1a170c", "#2a2513", "#facc15", "#fef9c3"],
    vars: {
      background: "#1a170c",
      card: "#211e10",
      sidebar: "#131108",
      secondary: "#302b17",
      muted: "#262212",
      accent: "#3b351d",
      primary: "#facc15",
      primaryForeground: "#171408",
      foreground: "#fffceb",
      textSecondary: "#c9c099",
      mutedForeground: "#a39973",
      border: "rgba(250, 212, 72, 0.12)",
      ring: "rgba(250, 204, 21, 0.4)",
    },
  },
  {
    id: "indigo",
    name: "Indigo",
    mode: "dark",
    swatches: ["#101224", "#1a1d3a", "#818cf8", "#e0e7ff"],
    vars: {
      background: "#101224",
      card: "#161930",
      sidebar: "#0b0d1b",
      secondary: "#212547",
      muted: "#1b1e3b",
      accent: "#282d57",
      primary: "#818cf8",
      primaryForeground: "#0b0d1e",
      foreground: "#eff1ff",
      textSecondary: "#a5abd4",
      mutedForeground: "#8187b3",
      border: "rgba(148, 158, 248, 0.12)",
      ring: "rgba(129, 140, 248, 0.42)",
    },
  },
  {
    id: "light",
    name: "Light",
    mode: "light",
    swatches: ["#fafafa", "#ffffff", "#e4e4e7", "#171717"],
    vars: {
      background: "#fafafa",
      card: "#ffffff",
      sidebar: "#f4f4f5",
      secondary: "#f4f4f5",
      muted: "#f4f4f5",
      accent: "#efeff1",
      primary: "#171717",
      primaryForeground: "#fafafa",
      foreground: "#171717",
      textSecondary: "#525252",
      mutedForeground: "#5c5c63",
      border: "#e5e5e7",
      ring: "#52525b",
    },
  },
];

export const APP_FONT_PRESETS: readonly AppFontPreset[] = [
  {
    id: "inter",
    name: "Inter",
    stack: "var(--font-inter), ui-sans-serif, system-ui, -apple-system, sans-serif",
  },
  {
    id: "system",
    name: "System",
    stack: '"Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif',
  },
  {
    id: "geometric",
    name: "Geometric",
    stack: '"Avenir Next", "Century Gothic", var(--font-inter), sans-serif',
  },
  {
    id: "humanist",
    name: "Humanist",
    stack: '"Trebuchet MS", "Candara", "Segoe UI", sans-serif',
  },
  {
    id: "mono",
    name: "Mono",
    stack: "var(--font-jetbrains-mono), ui-monospace, SFMono-Regular, monospace",
  },
  {
    id: "editorial",
    name: "Serif",
    stack: 'Georgia, Cambria, "Times New Roman", serif',
  },
  {
    id: "compact",
    name: "Compact",
    stack: 'Bahnschrift, "Arial Narrow", var(--font-inter), sans-serif',
  },
];

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  themeId: "dark",
  interfaceGrid: false,
  fontId: "inter",
  customThemes: [],
};

export function loadAppearanceSettings(): AppearanceSettings {
  if (typeof window === "undefined") return DEFAULT_APPEARANCE;
  try {
    const raw = window.localStorage.getItem(APPEARANCE_STORAGE_KEY);
    if (!raw) return DEFAULT_APPEARANCE;
    const parsed = JSON.parse(raw) as Partial<AppearanceSettings>;
    return {
      themeId: typeof parsed.themeId === "string" ? parsed.themeId : "dark",
      interfaceGrid: Boolean(parsed.interfaceGrid),
      fontId: typeof parsed.fontId === "string" ? parsed.fontId : "inter",
      customThemes: Array.isArray(parsed.customThemes) ? parsed.customThemes : [],
    };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

export function saveAppearanceSettings(next: AppearanceSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(APPEARANCE_EVENT, { detail: next }));
  } catch {
    // Ignore storage quota issues
  }
}

export function buildCustomThemePreset(input: {
  name: string;
  mode: "dark" | "light";
  background: string;
  surface: string;
  accent: string;
  text: string;
}): AppearanceThemePreset {
  const slug = input.name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  const id = `custom-${slug || "theme"}-${Date.now().toString(36).slice(-4)}`;
  const isDark = input.mode === "dark";
  return {
    id,
    name: input.name.trim().slice(0, 28) || "Custom",
    mode: input.mode,
    isCustom: true,
    swatches: [input.background, input.surface, input.accent, input.text],
    vars: {
      background: input.background,
      card: input.surface,
      sidebar: input.background,
      secondary: input.surface,
      muted: input.surface,
      accent: input.surface,
      primary: input.accent,
      primaryForeground: isDark ? "#0d0d0f" : "#ffffff",
      foreground: input.text,
      textSecondary: isDark ? "rgba(237, 237, 237, 0.72)" : "rgba(23, 23, 23, 0.68)",
      mutedForeground: isDark ? "rgba(237, 237, 237, 0.56)" : "rgba(23, 23, 23, 0.52)",
      border: isDark ? "rgba(255, 255, 255, 0.1)" : "rgba(0, 0, 0, 0.1)",
      ring: input.accent,
    },
  };
}

const CSS_VAR_KEYS: Array<keyof AppearanceThemePreset["vars"]> = [
  "background",
  "card",
  "sidebar",
  "secondary",
  "muted",
  "accent",
  "primary",
  "primaryForeground",
  "foreground",
  "textSecondary",
  "mutedForeground",
  "border",
  "ring",
];

function toCssVarName(k: keyof AppearanceThemePreset["vars"]): string {
  return `--${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
}

export function resolveActiveThemePreset(
  settings: AppearanceSettings
): AppearanceThemePreset {
  const allThemes = [...BUILTIN_THEME_PRESETS, ...settings.customThemes];
  return (
    allThemes.find((t) => t.id === settings.themeId) ?? BUILTIN_THEME_PRESETS[0]
  );
}

export function toggleLightDarkAppearance(
  setNextTheme?: (mode: string) => void
): AppearanceSettings {
  const cur = loadAppearanceSettings();
  const active = resolveActiveThemePreset(cur);
  const nextThemeId = active.mode === "dark" ? "light" : "dark";
  const next: AppearanceSettings = { ...cur, themeId: nextThemeId };
  saveAppearanceSettings(next);
  applyAppearanceToDocument(next, setNextTheme);
  return next;
}

export function applyAppearanceToDocument(
  settings: AppearanceSettings,
  setNextTheme?: (mode: string) => void
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const active = resolveActiveThemePreset(settings);

  // Sync HTML class & colorScheme immediately so Light/Dark switch takes effect atomically
  root.classList.toggle("dark", active.mode === "dark");
  root.classList.toggle("light", active.mode === "light");
  root.style.colorScheme = active.mode;

  if (setNextTheme) {
    setNextTheme(active.mode);
  }

  // Reset inline vars for pure default dark/light, or apply palette vars cleanly
  if (active.id === "dark" || active.id === "light") {
    for (const k of CSS_VAR_KEYS) {
      root.style.removeProperty(toCssVarName(k));
    }
    root.style.removeProperty("--popover");
    root.style.removeProperty("--surface");
    root.style.removeProperty("--canvas");
    root.style.removeProperty("--sidebar-accent");
    root.style.removeProperty("--sidebar-border");
    root.style.removeProperty("--card-foreground");
    root.style.removeProperty("--popover-foreground");
    root.style.removeProperty("--sidebar-foreground");
  } else {
    for (const k of CSS_VAR_KEYS) {
      root.style.setProperty(toCssVarName(k), active.vars[k]);
    }
    root.style.setProperty("--popover", active.vars.card);
    root.style.setProperty("--surface", active.vars.card);
    root.style.setProperty("--canvas", active.vars.background);
    root.style.setProperty("--sidebar-accent", active.vars.secondary);
    root.style.setProperty("--sidebar-border", active.vars.border);
    root.style.setProperty("--card-foreground", active.vars.foreground);
    root.style.setProperty("--popover-foreground", active.vars.foreground);
    root.style.setProperty("--sidebar-foreground", active.vars.foreground);
  }

  if (settings.interfaceGrid) {
    root.setAttribute("data-bitter-grid", "true");
  } else {
    root.removeAttribute("data-bitter-grid");
  }

  const font =
    APP_FONT_PRESETS.find((f) => f.id === settings.fontId) ?? APP_FONT_PRESETS[0];
  root.style.setProperty("--font-sans", font.stack);
  document.body.style.fontFamily = font.stack;
}
