"use client";

import * as React from "react";
import { isTauriDesktop, windowIsMaximized } from "@/lib/tauri";

export function DesktopWindowFrame() {
  const [visible, setVisible] = React.useState(false);

  React.useEffect(() => {
    if (!isTauriDesktop()) return;

    const sync = () => {
      windowIsMaximized()
        .then((isMax) => setVisible(!isMax))
        .catch(() => setVisible(true));
    };

    sync();
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, []);

  if (!visible) return null;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[100] border border-foreground/12"
    />
  );
}
