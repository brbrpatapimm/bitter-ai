import type { CdpBatchStep, GoogleFormQuestionInput } from "@/lib/browser-cdp";
import type { MouseSequenceStep } from "@/lib/mouse-control";
import type { OpenWindowInfo } from "@/lib/screen-monitor";

export interface AppUiElement {
  name: string;
  controlType: string;
  tag?: string;
  value?: string;
  x: number;
  y: number;
  xPct: number;
  yPct: number;
  canInvoke: boolean;
  canToggle: boolean;
  canSetValue: boolean;
}

export interface InspectAppUiResult {
  ok: boolean;
  method?: string;
  app?: string;
  url?: string;
  title?: string;
  windowRect?: { left: number; top: number; width: number; height: number };
  summary?: string;
  elements: AppUiElement[];
  totalMatched?: number;
  error?: string;
}

export interface ControlAppParams {
  app?: string;
  action:
    | "list_apps"
    | "list_tabs"
    | "enable_browser_cdp"
    | "navigate_url"
    | "search_youtube"
    | "click_element"
    | "click_xy"
    | "mouse_position"
    | "mouse_move"
    | "mouse_click"
    | "mouse_drag"
    | "mouse_sequence"
    | "type_text"
    | "press_key"
    | "media"
    | "scroll"
    | "window"
    | "launch"
    | "batch"
    | "eval_js"
    | "whatsapp_send"
    | "google_forms_build"
    | "check_page_health"
    | "extract_page";
  search?: string;
  url?: string;
  openNewTab?: boolean;
  query?: string;
  autoplay?: boolean;
  tabMatch?: string;
  elementName?: string;
  selector?: string;
  clearFirst?: boolean;
  screen?: boolean;
  x?: number;
  y?: number;
  xPct?: number;
  yPct?: number;
  fromX?: number;
  fromY?: number;
  fromXPct?: number;
  fromYPct?: number;
  toX?: number;
  toY?: number;
  toXPct?: number;
  toYPct?: number;
  durationMs?: number;
  button?: "left" | "right" | "double" | "triple" | "middle";
  text?: string;
  pressEnter?: boolean;
  keys?: string;
  mediaAction?:
    | "play"
    | "pause"
    | "play_pause"
    | "next"
    | "previous"
    | "mute"
    | "volume_up"
    | "volume_down";
  direction?: "up" | "down" | "left" | "right";
  amount?: number;
  windowAction?: "focus" | "minimize" | "maximize" | "restore" | "close";
  target?: string;
  script?: string;
  steps?: CdpBatchStep[];
  mouseSteps?: MouseSequenceStep[];
  keepFocus?: boolean;
  contact?: string;
  messages?: string[];
  extractMode?: "auto" | "article" | "tables" | "items" | "forms" | "links";
  formTitle?: string;
  formDescription?: string;
  questions?: GoogleFormQuestionInput[];
}

export interface ControlAppResult {
  ok: boolean;
  method?: string;
  app?: string;
  title?: string;
  titleBefore?: string;
  titleAfter?: string;
  url?: string;
  verifiedChanged?: boolean;
  detail?: string;
  restoredPreviousWindow?: boolean;
  runningApps?: Array<{ app: string; title: string }>;
  installedApps?: Array<{ name: string; appId: string }>;
  tabs?: Array<{ id: string; title: string; url: string }>;
  results?: Array<{ index: number; title: string; url: string }>;
  videoState?: { paused: boolean; currentTime: number; duration: number; muted: boolean };
  data?: unknown;
  completedSteps?: number;
  totalSteps?: number;
  ambiguousContacts?: string[];
  elapsedMs?: number;
  abortedByKillSwitch?: boolean;
  killSwitchReason?: string;
  blockedFatalWindow?: boolean;
  cursor?: { x: number; y: number };
  screenBounds?: {
    left: number;
    top: number;
    width: number;
    height: number;
    primaryWidth: number;
    primaryHeight: number;
  };
  activeWindow?: {
    app: string;
    title: string;
    left: number;
    top: number;
    width: number;
    height: number;
  };
  error?: string;
}

export interface DirectFastPathMatch {
  label: string;
  params: ControlAppParams;
  formatReply: (res: ControlAppResult) => string;
}

export interface WorkerCaptureResponse {
  ok?: boolean;
  activeApp?: string;
  activeTitle?: string;
  capturedTarget?: "window" | "desktop";
  matchedApp?: string;
  width?: number;
  height?: number;
  originalWidth?: number;
  originalHeight?: number;
  windowLeft?: number;
  windowTop?: number;
  imageBase64?: string;
  annotatedBase64?: string;
  openWindows?: OpenWindowInfo[] | OpenWindowInfo;
  error?: string;
}
