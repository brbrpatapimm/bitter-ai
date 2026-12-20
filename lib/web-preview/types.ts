export interface PreviewViewportSpec {
  name: string;
  width: number;
  height: number;
  mobile: boolean;
}

export interface OverflowingElementInfo {
  selector: string;
  rightPx: number;
  overflowPx: number;
  widthPx: number;
}

export interface ViewportAuditResult {
  name: string;
  width: number;
  height: number;
  mobile: boolean;
  screenshotPath: string;
  dataUrl: string;
  bytes: number;
  title: string;
  scrollWidth: number;
  clientWidth: number;
  scrollHeight: number;
  horizontalOverflowPx: number;
  overflowingElements: OverflowingElementInfo[];
  imgCount: number;
  brokenImgCount: number;
  svgCount: number;
  fontsLoaded: string[];
  h1Text: string;
}

export interface PreviewInteractionStep {
  action: "click" | "press" | "type" | "wait" | "assert_text" | "assert_selector" | "assert_absent";
  selector?: string;
  key?: string;
  text?: string;
  waitMs?: number;
}

export interface InteractionAuditResult {
  stepsExecuted: number;
  domChanged: boolean;
  canvasChanged: boolean | null;
  anyStateChanged: boolean;
  assertionsPassed?: number;
  assertionsFailed?: number;
  details: string[];
  errors: string[];
}

export interface PreviewFailedRequest {
  url: string;
  status?: number;
  method?: string;
  reason: string;
}

export interface PreviewWebPageResult {
  ok: boolean;
  targetUrl: string;
  browserUsed?: string;
  elapsedMs: number;
  consoleErrors: string[];
  pageErrors: string[];
  failedRequests?: PreviewFailedRequest[];
  viewports: ViewportAuditResult[];
  interactionAudit?: InteractionAuditResult;
  summary: string;
  error?: string;
}

export interface GenerateVisualAssetResult {
  ok: boolean;
  savedPath?: string;
  relativePath?: string;
  mimeType?: string;
  bytes?: number;
  provider?: "gemini-image" | "openai-image" | "openrouter-image" | "wikimedia-commons-photo";
  attribution?: string;
  dataUrl?: string;
  error?: string;
}

export const DEFAULT_VIEWPORTS: PreviewViewportSpec[] = [
  { name: "desktop", width: 1440, height: 900, mobile: false },
  { name: "mobile", width: 390, height: 844, mobile: true },
];
