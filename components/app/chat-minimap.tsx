"use client";

import * as React from "react";
import {
  AnimatePresence,
  motion,
  useMotionValue,
  useSpring,
  useTransform,
  type MotionValue,
} from "motion/react";
import { cn } from "@/lib/utils";
import { presets } from "@/lib/motion";

export interface MinimapItem {
  id: string;
  role: "user" | "assistant";
  turnLabel: string;
  preview: string;
  hasTools?: boolean;
}

interface ChatMinimapRailProps {
  items: MinimapItem[];
  activeId: string | null;
  onJumpTo: (id: string, immediate?: boolean) => void;
}

const RAIL_MAX_WIDTH = 28;
const PROXIMITY_REACH = 48;

/**
 * Individual proximity-swelling tick modeled after Wingo UI `proximity-sidebar`:
 * smoothly scales outward from right center as the cursor nears it.
 */
function ProximityTick({
  item,
  index,
  isActive,
  isHovered,
  isDense,
  mouseY,
  onHover,
  onClick,
}: {
  item: MinimapItem;
  index: number;
  isActive: boolean;
  isHovered: boolean;
  isDense: boolean;
  mouseY: MotionValue<number>;
  onHover: (idx: number) => void;
  onClick: (id: string) => void;
}) {
  const btnRef = React.useRef<HTMLButtonElement | null>(null);
  const isUser = item.role === "user";
  const baseRatio = isActive ? 0.72 : isUser ? 0.44 : 0.28;
  const maxRatio = 1;

  const distance = useTransform(mouseY, (y) => {
    const rect = btnRef.current?.getBoundingClientRect();
    if (!rect || !Number.isFinite(y)) return PROXIMITY_REACH;
    return y - (rect.top + rect.height / 2);
  });

  const targetScaleX = useTransform(
    distance,
    [-PROXIMITY_REACH, 0, PROXIMITY_REACH],
    [baseRatio, maxRatio, baseRatio],
    { clamp: true }
  );

  // Exact Wingo UI proximity-sidebar spring parameters
  const scaleX = useSpring(targetScaleX, {
    stiffness: 320,
    damping: 34,
    mass: 0.7,
  });

  return (
    <button
      ref={btnRef}
      type="button"
      aria-label={`${isUser ? "You" : "Bitter AI"} ${item.turnLabel}`}
      onPointerEnter={() => onHover(index)}
      onClick={(e) => {
        e.stopPropagation();
        onClick(item.id);
      }}
      className={cn(
        "group flex w-full shrink items-center justify-end gap-1 border-0 bg-transparent p-0 focus-visible:outline-none",
        isDense ? "min-h-[6px] max-h-[11px] flex-1" : "h-3"
      )}
    >
      {item.hasTools && (
        <span
          className={cn(
            "size-[3px] shrink-0 rounded-full transition-opacity duration-150",
            isActive || isHovered
              ? "bg-foreground opacity-90"
              : "bg-foreground/45 opacity-55"
          )}
        />
      )}
      <motion.span
        style={{
          width: RAIL_MAX_WIDTH,
          scaleX,
          transformOrigin: "right center",
        }}
        className={cn(
          "block rounded-full transition-colors duration-150",
          isActive || isHovered
            ? "h-[3px] bg-foreground"
            : isUser
              ? "h-[2.5px] bg-foreground/45 group-hover:bg-foreground/85"
              : "h-[2px] bg-foreground/22 group-hover:bg-foreground/70"
        )}
      />
    </button>
  );
}

/**
 * #6 Message Minimap Scrubber upgraded with Wingo UI `proximity-sidebar` magnetic swell.
 * Hovering along the rail smoothly swells neighboring ticks; click or drag vertically to scrub.
 */
export function ChatMinimapRail({
  items,
  activeId,
  onJumpTo,
}: ChatMinimapRailProps) {
  const railRef = React.useRef<HTMLDivElement | null>(null);
  const mouseY = useMotionValue(Infinity);
  const [hoveredIdx, setHoveredIdx] = React.useState<number | null>(null);
  const [scrubbing, setScrubbing] = React.useState(false);
  const lastScrubIdRef = React.useRef<string | null>(null);

  const resolveIndexFromClientY = React.useCallback(
    (clientY: number) => {
      const rail = railRef.current;
      if (!rail || items.length === 0) return 0;
      const rect = rail.getBoundingClientRect();
      const ratio = Math.max(
        0,
        Math.min(1, (clientY - rect.top) / Math.max(1, rect.height))
      );
      return Math.min(items.length - 1, Math.floor(ratio * items.length));
    },
    [items.length]
  );

  React.useEffect(() => {
    if (!scrubbing) return;

    const handleMove = (e: PointerEvent) => {
      mouseY.set(e.clientY);
      const idx = resolveIndexFromClientY(e.clientY);
      setHoveredIdx(idx);
      const item = items[idx];
      if (item && item.id !== lastScrubIdRef.current) {
        lastScrubIdRef.current = item.id;
        onJumpTo(item.id, false);
      }
    };

    const handleUp = () => {
      setScrubbing(false);
      lastScrubIdRef.current = null;
      mouseY.set(Infinity);
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
    };
  }, [scrubbing, items, resolveIndexFromClientY, onJumpTo, mouseY]);

  if (items.length < 2) return null;

  const previewItem = hoveredIdx !== null ? items[hoveredIdx] ?? null : null;
  const previewTopPct =
    hoveredIdx !== null && items.length > 0
      ? Math.max(8, Math.min(92, ((hoveredIdx + 0.5) / items.length) * 100))
      : 50;
  const isDense = items.length > 26;

  return (
    <div
      className="pointer-events-none absolute top-4 right-2 bottom-4 z-20 flex items-center"
      aria-label="Conversation minimap navigation"
    >
      <div
        ref={railRef}
        onPointerMove={(e) => {
          mouseY.set(e.clientY);
          const idx = resolveIndexFromClientY(e.clientY);
          setHoveredIdx(idx);
        }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          mouseY.set(e.clientY);
          const idx = resolveIndexFromClientY(e.clientY);
          setHoveredIdx(idx);
          setScrubbing(true);
          const item = items[idx];
          if (item) {
            lastScrubIdRef.current = item.id;
            onJumpTo(item.id, false);
          }
        }}
        onPointerLeave={() => {
          if (!scrubbing) {
            setHoveredIdx(null);
            mouseY.set(Infinity);
          }
        }}
        className={cn(
          "pointer-events-auto relative flex max-h-full w-9 flex-col items-end justify-center rounded-full py-2 pr-1.5 select-none",
          isDense ? "gap-0.5" : "gap-1.5",
          scrubbing ? "cursor-grabbing" : "cursor-pointer"
        )}
      >
        <AnimatePresence>
          {previewItem && (
            <motion.div
              key="minimap-preview"
              {...presets.tooltip}
              style={{ top: `${previewTopPct}%` }}
              className="pointer-events-none absolute right-10 w-[228px] -translate-y-1/2 rounded-lg border border-border bg-card/95 px-2.5 py-2 shadow-[var(--elevation-floating)] backdrop-blur-sm transition-[top] duration-120 ease-[var(--motion-ease-out)]"
            >
              <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-muted-foreground">
                <span>{previewItem.role === "user" ? "You" : "Bitter AI"}</span>
                <span className="tabular-nums">{previewItem.turnLabel}</span>
              </div>
              <p className="mt-1 line-clamp-2 text-[11.5px] leading-snug text-foreground">
                {previewItem.preview || "(empty)"}
              </p>
            </motion.div>
          )}
        </AnimatePresence>

        {items.map((item, idx) => (
          <ProximityTick
            key={item.id}
            item={item}
            index={idx}
            isActive={item.id === activeId}
            isHovered={idx === hoveredIdx}
            isDense={isDense}
            mouseY={mouseY}
            onHover={setHoveredIdx}
            onClick={(id) => onJumpTo(id, false)}
          />
        ))}
      </div>
    </div>
  );
}
