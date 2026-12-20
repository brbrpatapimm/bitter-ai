import "server-only";

export {
  readMonitorSettings,
  writeMonitorSettings,
  clearMonitorHistory,
  detectAmbientScreenHint,
  getMonitorSnapshotState,
  buildLiveScreenContextPrompt,
  type MonitorSettings,
  type AmbientScreenHint,
  type OpenWindowInfo,
  type ScreenActivityEntry,
} from "@/lib/screen-monitor/settings";
export { captureDesktopSnapshot } from "@/lib/screen-monitor/capture";
