import { BitterLoadingScreen } from "@/components/app/bitter-loading-screen";

const EARLY_WORKSPACE_BOOT_SCRIPT = `
(function () {
  try {
    if (typeof window.__BITTER_BOOT_START__ !== "number") {
      window.__BITTER_BOOT_START__ = performance.now();
    }
    // IMPORTANT: Do NOT call window_set_mode("workspace") here!
    // Desktop stays in its compact floating 356x164 splash until WorkspaceShell is mounted & ready.
  } catch {
    // Ignore early inline boot script failures before React mounts
  }
})();
`;

export default function AppLoading() {
  return (
    <>
      <script
        dangerouslySetInnerHTML={{ __html: EARLY_WORKSPACE_BOOT_SCRIPT }}
      />
      <BitterLoadingScreen statusText="Preparing workspace" />
    </>
  );
}
