import * as React from "react";
import { invokeTauri, isTauriDesktop, openExternalUrl } from "@/lib/tauri";

export function useDesktopWorkspace() {
  const [isDesktop, setIsDesktop] = React.useState(false);

  const terminalMode: "local" | "cloud" = isDesktop ? "local" : "cloud";
  const [defaultLocalDir, setDefaultLocalDir] = React.useState("");
  const [localCwd, setLocalCwd] = React.useState("");

  React.useEffect(() => {
    if (!isTauriDesktop()) return;
    setIsDesktop(true);
    invokeTauri<string>("get_default_local_dir")
      .then((dir) => {
        if (dir) {
          setDefaultLocalDir(dir);
          setLocalCwd((prev) => prev || dir);
        }
      })
      .catch(() => { });

    // Intercept ALL external http(s):// link clicks inside Tauri WebView2 and open them
    // directly in the user's system default browser (WebView2 blocks target="_blank" popups).
    const onDocumentLinkClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      const rawHref = (anchor.getAttribute("href") || "").trim();
      if (!/^https?:\/\//i.test(rawHref)) return;
      try {
        const parsed = new URL(rawHref);
        const isSameOrigin = parsed.origin === window.location.origin;
        if (isSameOrigin && anchor.target !== "_blank") return;
      } catch {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      void openExternalUrl(rawHref);
    };

    document.addEventListener("click", onDocumentLinkClick, true);
    return () => {
      document.removeEventListener("click", onDocumentLinkClick, true);
    };
  }, []);

  return {
    isDesktop,
    terminalMode,
    defaultLocalDir,
    localCwd,
    setLocalCwd,
  };
}
