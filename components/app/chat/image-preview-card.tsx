"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import { Download, Image as ImageIcon, Maximize2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { springs } from "@/lib/motion";
import type { ImagePreviewItem } from "@/lib/types";

export function ImagePreviewCard({ item }: { item: ImagePreviewItem }) {
  const [zoomed, setZoomed] = React.useState(false);

  const handleDownload = () => {
    const ext = item.dataUrl.startsWith("data:image/png") ? "png" : "jpg";
    const safeName = item.title
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "screenshot";
    const a = document.createElement("a");
    a.href = item.dataUrl;
    a.download = `${safeName}.${ext}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  return (
    <>
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex items-center justify-between gap-2 border-b border-border bg-secondary/25 px-3.5 py-2 text-xs">
          <div className="flex min-w-0 items-center gap-2">
            <ImageIcon className="size-3.5 shrink-0 stroke-[1.5] text-muted-foreground" />
            <span className="truncate font-medium text-foreground">{item.title}</span>
            {item.subtitle && (
              <span className="hidden truncate text-[11px] text-muted-foreground sm:inline">
                · {item.subtitle}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {item.width && item.height && (
              <span className="mr-1 font-mono text-[10.5px] tabular-nums text-muted-foreground">
                {item.width}×{item.height}
              </span>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              title="Download image"
              aria-label="Download image"
              onClick={handleDownload}
              className="size-6 text-muted-foreground hover:text-foreground"
            >
              <Download className="size-3" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              title="Expand full view"
              aria-label="Expand full view"
              onClick={() => setZoomed(true)}
              className="size-6 text-muted-foreground hover:text-foreground"
            >
              <Maximize2 className="size-3" />
            </Button>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setZoomed(true)}
          title="Click to zoom"
          className="group relative block w-full overflow-hidden bg-background/60 text-left"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={item.dataUrl}
            alt={item.title}
            className="max-h-[420px] w-full object-contain transition-transform duration-200 group-hover:scale-[1.005]"
          />
        </button>
      </div>

      <AnimatePresence>
        {zoomed && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setZoomed(false)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-6 backdrop-blur-xs"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              transition={springs.snappy}
              onClick={(e) => e.stopPropagation()}
              className="relative flex max-h-[92vh] max-w-[92vw] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl"
            >
              <div className="flex items-center justify-between gap-4 border-b border-border px-4 py-2.5 text-xs">
                <div className="min-w-0 truncate">
                  <span className="font-medium text-foreground">{item.title}</span>
                  {item.subtitle && (
                    <span className="ml-2 text-muted-foreground">{item.subtitle}</span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={handleDownload}
                    className="h-7 gap-1 px-2 text-xs"
                  >
                    <Download className="size-3" />
                    <span>Download</span>
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label="Close preview"
                    onClick={() => setZoomed(false)}
                  >
                    <X className="size-3.5" />
                  </Button>
                </div>
              </div>
              <div className="overflow-auto bg-background p-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={item.dataUrl}
                  alt={item.title}
                  className="max-h-[82vh] max-w-[88vw] object-contain"
                />
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
