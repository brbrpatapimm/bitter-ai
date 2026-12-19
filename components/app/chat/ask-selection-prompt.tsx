"use client";

import { AnimatePresence, motion } from "motion/react";
import type { ChatPaneProps } from "./chat-types";
import type { AskSelection } from "./use-ask-selection";

export function AskSelectionPrompt({ selectionPopup, attachQuotedSnippet, viewMode }: Pick<AskSelection, "selectionPopup" | "attachQuotedSnippet"> & { viewMode: ChatPaneProps["viewMode"] }) {
  return (
    <AnimatePresence>
      {selectionPopup && viewMode === "chat" && (
        <motion.div
          initial={{ opacity: 0, y: 4, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 2, scale: 0.96 }}
          transition={{ duration: 0.13, ease: [0.22, 1, 0.36, 1] }}
          style={{
            position: "fixed",
            top: selectionPopup.top,
            left: selectionPopup.left,
            transform: "translateX(-50%)",
          }}
          className="z-50"
        >
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            onClick={() => attachQuotedSnippet(selectionPopup.text)}
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-black/10 bg-white/95 px-2.5 text-[12px] font-medium text-zinc-900 shadow-[0_8px_24px_rgba(0,0,0,0.14),inset_0_1px_0_rgba(255,255,255,0.9)] backdrop-blur-md transition-colors hover:bg-zinc-50 dark:border-white/[0.12] dark:bg-[#17171b]/95 dark:text-zinc-100 dark:shadow-[0_12px_28px_rgba(0,0,0,0.58),inset_0_1px_0_rgba(255,255,255,0.11)] dark:hover:bg-[#222228]"
          >
            <span className="size-1.5 rounded-full bg-current opacity-75" />
            <span>Ask</span>
            <span className="ml-0.5 font-mono text-[10px] opacity-50">Ctrl+L</span>
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
