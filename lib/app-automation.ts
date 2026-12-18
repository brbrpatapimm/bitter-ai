import "server-only";

// Compatibility facade: preserves the historical `@/lib/app-automation` public API.
// Cohesive desktop automation modules now live under `lib/automation/*`.

export type {
  AppUiElement,
  ControlAppParams,
  ControlAppResult,
  DirectFastPathMatch,
  InspectAppUiResult,
} from "./automation/types";

export {
  evaluateAppControlSafety,
  type AppControlSafetyVerdict,
} from "./automation/safety";

export {
  NON_DESKTOP_RESEARCH_OR_INFO_RE,
  expandSequentialMessages,
  isPureDesktopControlTurn,
} from "./automation/intent";

export {
  captureWindowViaWorker,
  shutdownAppAutomationWorker,
  warmAppAutomationWorker,
} from "./automation/ps-worker";

export { controlDesktopApp, inspectAppUi } from "./automation/control";

export {
  matchDirectDesktopFastPath,
  tryDirectDesktopFastPath,
} from "./automation/fast-path";
