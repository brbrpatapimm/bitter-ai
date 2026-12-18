export const DEFAULT_CDP_PORT = 9222;

export interface CdpPoolSession {
  isOpen(): boolean;
  forceClose(): void;
}

export interface CdpTabInfo {
  id: string;
  title: string;
  url: string;
  type: string;
  webSocketDebuggerUrl?: string;
}

export interface CdpStatusResult {
  connected: boolean;
  port: number;
  browser?: string;
  tabCount: number;
  tabs: Array<{ id: string; title: string; url: string }>;
  error?: string;
}

export interface CdpActionResult {
  ok: boolean;
  method: string;
  verifiedChanged?: boolean;
  url?: string;
  title?: string;
  detail?: string;
  results?: Array<{ index: number; title: string; url: string }>;
  videoState?: { paused: boolean; currentTime: number; duration: number; muted: boolean };
  elements?: Array<{ text: string; tag: string; role?: string }>;
  data?: unknown;
  completedSteps?: number;
  totalSteps?: number;
  ambiguousContacts?: string[];
  error?: string;
}

export interface CdpBatchStep {
  action: "click" | "type" | "press_key" | "scroll" | "wait" | "eval_js" | "navigate";
  elementName?: string;
  selector?: string;
  text?: string;
  clearFirst?: boolean;
  pressEnter?: boolean;
  keys?: string;
  direction?: "up" | "down";
  amount?: number;
  waitMs?: number;
  script?: string;
  url?: string;
}

export interface CdpDomElement {
  name: string;
  controlType: string;
  tag: string;
  region?: string;
  href?: string;
  checked?: boolean;
  disabled?: boolean;
  value?: string;
  x: number;
  y: number;
  xPct: number;
  yPct: number;
  canInvoke: boolean;
  canToggle: boolean;
  canSetValue: boolean;
}

export interface CdpInspectResult {
  ok: boolean;
  method: string;
  app?: string;
  url?: string;
  title?: string;
  windowRect?: { left: number; top: number; width: number; height: number };
  elements: CdpDomElement[];
  summary?: string;
  totalMatched?: number;
  error?: string;
}

export interface GoogleFormQuestionInput {
  question: string;
  options?: string[];
}

export interface WaCandidate {
  x: number;
  y: number;
  name: string;
  section: "chat" | "group" | "unknown";
}
