import { BitterLoadingScreen } from "@/components/app/bitter-loading-screen";

const EARLY_WORKSPACE_BOOT_SCRIPT = `
(function () {
  try {
    if (typeof window.__BITTER_BOOT_START__ !== "number") {
      window.__BITTER_BOOT_START__ = performance.now();
    }
    var inv =
      (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) ||
      (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke);
    if (typeof inv === "function") {
      inv("window_set_mode", { mode: "workspace" }).catch(function () {});
    }
  } catch (e) {}
})();
`;

export default function AppLoading() {
  return (
    <>
      <script
        dangerouslySetInnerHTML={{ __html: EARLY_WORKSPACE_BOOT_SCRIPT }}
      />
      <BitterLoadingScreen statusText="Connecting local workspace" />
    </>
  );
}
