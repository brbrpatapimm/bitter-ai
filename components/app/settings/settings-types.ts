import type * as React from "react";
import {
  Cpu,
  Eye,
  Keyboard,
  KeyRound,
  MessageSquare,
  Palette,
  Plug,
  SlidersHorizontal,
  UserRound,
} from "lucide-react";
import type { AvailableModel } from "@/lib/models";
import type { KeybindActionId, KeybindDefinition } from "@/lib/keybinds-store";
import type { EffortLevel, ProfileData } from "@/lib/types";

export type SettingsTab =
  | "appearance"
  | "personalization"
  | "agent"
  | "providers"
  | "model"
  | "monitor"
  | "keybinds"
  | "tokens"
  | "account"
  | "general";

export type CanonicalSettingsTab = Exclude<SettingsTab, "general">;

export interface MonitorSettingsState {
  enabled: boolean;
  intervalSec: 5 | 10 | 20 | 30;
  captureScreenshots: boolean;
  includeInChat: boolean;
  allowAppControl?: boolean;
  ambientAssistant?: boolean;
}

export interface MonitorHistoryItem {
  id: string;
  capturedAt: string;
  activeApp: string;
  activeTitle: string;
  hasScreenshot: boolean;
}

export interface MonitorSnapshotPreview {
  id: string;
  capturedAt: string;
  activeApp: string;
  activeTitle: string;
  width?: number;
  height?: number;
  screenshotDataUrl?: string;
  error?: string;
}

export interface CdpStatusState {
  connected: boolean;
  port: number;
  browser?: string;
  tabCount: number;
}

export interface HabitItem {
  id: string;
  scope: string;
  trigger: string;
  action: string;
  safety: "auto" | "confirm";
  status: "confirmed" | "candidate";
}

export interface EpisodicMemoryItem {
  id: number;
  scope: string;
  category: "preference" | "fact" | "pitfall" | "workflow" | "decision" | "episode";
  memoryKind: "preference" | "fact" | "hypothesis";
  sourceKind: "user_confirmed" | "code_verified" | "inferred";
  title: string;
  content: string;
  createdAt?: number;
  confirmedAt: number | null;
  expiresAt: number | null;
  filePath: string | null;
  fileHash?: string | null;
  versionHash?: string;
  needsReview?: boolean;
  recallReason?: string;
}

export interface ActiveWorkspaceRef {
  id: string;
  name: string;
  localPath?: string | null;
}

export type SearchKeyProvider = "tavily" | "brave" | "serpapi" | "tineye";

export type SubagentRoutingMode = "inherit_parent" | "auto" | "custom";
export type SubagentRoleKey = "planner" | "explorer" | "coder" | "reviewer" | "verifier";

export interface SubagentRoutingState {
  mode: SubagentRoutingMode;
  allowCrossProviderFallback: boolean;
  roleModels: Partial<Record<SubagentRoleKey, string>>;
  allowedFallbackModels?: string[];
}

export interface SearchKeyStatus {
  provider: SearchKeyProvider;
  configured: boolean;
  source: "settings" | "env" | "none";
  masked: string;
}

export interface PendingKeybindConflict {
  targetId: KeybindActionId;
  chord: string;
  conflictDef: KeybindDefinition;
}

export interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialTab?: SettingsTab;
  openCustomProviderSignal?: number;
  profile: ProfileData;
  models: AvailableModel[];
  activeWorkspace?: ActiveWorkspaceRef | null;
  onProfileChange: (next: ProfileData) => void;
  onMonitorSettingsChange?: (settings: MonitorSettingsState) => void;
  onDefaultEffortChange?: (effort: EffortLevel) => void;
  onModelsUpdated?: () => void;
}

export interface SettingsNavItem {
  id: CanonicalSettingsTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  keywords: string;
}

export const SETTINGS_NAV: SettingsNavItem[] = [
  {
    id: "appearance",
    label: "Appearance",
    icon: Palette,
    keywords: "theme dark light color swatch custom font grid ui style",
  },
  {
    id: "personalization",
    label: "Personalization",
    icon: MessageSquare,
    keywords:
      "personalization style tone voice combine traits direct critical mentor casual formal code first tables filler emoji language live updates custom instructions",
  },
  {
    id: "agent",
    label: "Agent",
    icon: SlidersHorizontal,
    keywords: "output style concise detailed memory notes behavior subagents routing fallback planner explorer coder reviewer verifier",
  },
  {
    id: "providers",
    label: "Providers",
    icon: Plug,
    keywords:
      "provider login oauth opencode chatgpt claude grok gemini copilot cursor cline pi muse inception deepseek openrouter hermes kimi devin mistral sakelar siliconflow chutes together fireworks perplexity sambanova deepinfra hyperbolic venice nebius featherless",
  },
  {
    id: "model",
    label: "Models & Gateways",
    icon: Cpu,
    keywords:
      "default model effort thinking freellmapi gateway 9router openrouter groq gemini nvidia mistral cloudflare ollama lmstudio custom",
  },
  {
    id: "monitor",
    label: "Monitor",
    icon: Eye,
    keywords: "screen screenshot capture cdp brave chrome browser interval snapshot background",
  },
  {
    id: "keybinds",
    label: "Keybinds",
    icon: Keyboard,
    keywords: "shortcut hotkey keyboard binding command palette sidebar panel chat",
  },
  {
    id: "tokens",
    label: "Tokens",
    icon: KeyRound,
    keywords: "cli api token device revoke key",
  },
  {
    id: "account",
    label: "Account",
    icon: UserRound,
    keywords: "profile user sign out logout",
  },
];

export function toCanonicalTab(tab?: SettingsTab): CanonicalSettingsTab {
  if (!tab || tab === "general") return "appearance";
  return tab;
}
