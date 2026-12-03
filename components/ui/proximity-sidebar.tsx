"use client"

// Wingo UI · MIT License · https://wingo-ui.com/legal/license#mit

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from "react"
import {
  motion,
  useMotionValue,
  useSpring,
  useTransform,
  type MotionValue,
} from "motion/react"

import { usePrefersReducedMotion } from "@/lib/motion"
import { cn } from "@/lib/utils"
import { useDefaults } from "@/lib/ui-config"

type Side = "left" | "right"
type SectionKind = "title" | "subtitle" | "section" | "body"
type SectionLevel = 1 | 2 | 3 | 4 | 5 | 6

export type ProximitySection = {
  id: string
  label: string
  kind?: SectionKind
  level?: SectionLevel
}

type DashPreset = {
  base: number
  bump: number
  major: boolean
  className: string
}

type DashProps = {
  active: boolean
  mouseY: MotionValue<number>
  onSelect: (id: string) => void
  onFocusDash: (id: string) => void
  onBlurDash: () => void
  registerDash: (id: string, node: HTMLButtonElement | null) => void
  section: ProximitySection
  sectionKind: SectionKind
  side: Side
  length: number
  pitch: number
  thickness: number
  dashColor?: string
  activeColor?: string
  reach: number
  dashLabel: string
}

export type ProximitySidebarProps = Omit<ComponentProps<"nav">, "children" | "ref"> & {
  activeOffset?: number
  sections: ProximitySection[]
  side?: Side
  dashColor?: string
  activeColor?: string
  dashLength?: number
  gap?: number
  thickness?: number
  label?: string
  reach?: number
  inset?: number
  updateHash?: boolean
  dashLabel?: string
}

// the preset lengths below are drawn for a 110px rail and scale with dashLength
const BASE_DASH_WIDTH = 110
const SCROLL_IDLE_RESET_DELAY = 80
// a tap that ends a scrub also fires click on some browsers, so the second select is dropped
const SCRUB_CLICK_GUARD = 500

const DASH_PRESETS: Record<SectionKind, DashPreset> = {
  title: {
    base: 40,
    bump: 70,
    major: true,
    className: "bg-foreground",
  },
  subtitle: {
    base: 36,
    bump: 64,
    major: true,
    className: "bg-foreground",
  },
  section: {
    base: 30,
    bump: 56,
    major: false,
    className: "bg-muted-foreground/40",
  },
  body: {
    base: 24,
    bump: 50,
    major: false,
    className: "bg-muted-foreground/40",
  },
}

const custom = (color: string | undefined) =>
  color && color !== "auto" ? color : undefined

const getSectionElement = (id: string) =>
  typeof document === "undefined" ? null : document.getElementById(id)

const getSectionKind = (section: ProximitySection): SectionKind => {
  if (section.kind) return section.kind
  if (section.level === 1) return "title"
  if (section.level === 2) return "subtitle"
  if (section.level === 3) return "section"
  return "body"
}

const getElementSectionKind = (id: string): SectionKind | undefined => {
  const heading = getSectionElement(id)?.querySelector("h1, h2, h3, h4, h5, h6")
  const tagName = heading?.tagName.toLowerCase()

  if (tagName === "h1") return "title"
  if (tagName === "h2") return "subtitle"
  if (tagName === "h3") return "section"
  if (tagName) return "body"
}

const getScrollParent = (element: HTMLElement) => {
  let parent = element.parentElement

  while (parent) {
    const { overflowY } = window.getComputedStyle(parent)

    if (/(auto|scroll|overlay)/.test(overflowY)) {
      return parent
    }

    parent = parent.parentElement
  }

  return window
}

const Dash = ({
  active,
  mouseY,
  onSelect,
  onFocusDash,
  onBlurDash,
  registerDash,
  section,
  sectionKind,
  side,
  length,
  pitch,
  thickness,
  dashColor,
  activeColor,
  reach,
  dashLabel,
}: DashProps) => {
  const ref = useRef<HTMLButtonElement>(null)
  const preset = DASH_PRESETS[sectionKind]
  const activeWidth = preset.base + preset.bump

  useEffect(() => {
    registerDash(section.id, ref.current)
    return () => registerDash(section.id, null)
  }, [registerDash, section.id])

  const distance = useTransform(mouseY, (y) => {
    const rect = ref.current?.getBoundingClientRect()
    if (!rect) return reach
    return y - (rect.top + rect.height / 2)
  })

  const targetScaleX = useTransform(
    distance,
    [-reach, 0, reach],
    [
      preset.base / BASE_DASH_WIDTH,
      activeWidth / BASE_DASH_WIDTH,
      preset.base / BASE_DASH_WIDTH,
    ],
    { clamp: true }
  )

  const scaleX = useSpring(targetScaleX, {
    stiffness: 320,
    damping: 34,
    mass: 0.7,
  })

  // minor dashes keep their quieter tone when a custom color is set
  const fill =
    active && activeColor
      ? activeColor
      : dashColor
        ? preset.major
          ? dashColor
          : `color-mix(in oklab, ${dashColor} 40%, transparent)`
        : undefined

  return (
    <button
      ref={ref}
      type="button"
      data-slot="proximity-sidebar-dash"
      data-kind={sectionKind}
      data-active={active || undefined}
      aria-current={active ? "location" : undefined}
      aria-label={dashLabel.replace("{label}", section.label)}
      title={section.label}
      // each dash owns the band up to its neighbours, so the whole rail is clickable
      className="group flex shrink-0 items-center border-0 bg-transparent p-0 outline-none"
      style={{ width: length, height: pitch }}
      onClick={() => onSelect(section.id)}
      onFocus={() => onFocusDash(section.id)}
      onBlur={onBlurDash}
    >
      <motion.span
        className={cn(
          "block transition-colors duration-150 ease-out group-focus-visible:ring-2 group-focus-visible:ring-ring group-focus-visible:ring-offset-2",
          !fill && preset.className
        )}
        style={{
          height: thickness,
          scaleX,
          transformOrigin: side === "left" ? "left center" : "right center",
          width: length,
          backgroundColor: fill,
        }}
      />
    </button>
  )
}

const ProximitySidebar = (proximitySidebarProps: ProximitySidebarProps) => {
  const {
    activeOffset = 0.4,
    className = "",
    side = "left",
    sections,
    dashColor = "auto",
    activeColor = "auto",
    dashLength = 110,
    gap = 8,
    thickness = 1,
    label = "Page sections",
    reach: reachProp = 40,
    inset = 32,
    updateHash = true,
    dashLabel = "Go to {label}",
    style,
    ...props
  } = useDefaults("proximity-sidebar", proximitySidebarProps)
  const length = Math.max(24, dashLength)
  const weight = Math.max(1, thickness)
  // the dash plus the gap below it; the dashes sit on the same pitch as before, just with no dead space
  const pitch = Math.max(0, gap) + weight
  const mouseY = useMotionValue(Infinity)
  const shouldReduceMotion = usePrefersReducedMotion()
  const reach = Math.max(1, reachProp)
  const dashRefs = useRef(new Map<string, HTMLButtonElement>())
  const pointerInside = useRef(false)
  const resetTimer = useRef<number | null>(null)
  const scrubPointer = useRef<number | null>(null)
  const scrubbedAt = useRef(0)
  const [activeId, setActiveId] = useState(sections[0]?.id)
  const [detectedKinds, setDetectedKinds] = useState<Record<string, SectionKind>>(
    {}
  )

  const sectionIds = useMemo(
    () => sections.map((section) => section.id).join("|"),
    [sections]
  )

  const registerDash = useCallback(
    (id: string, node: HTMLButtonElement | null) => {
      if (node) {
        dashRefs.current.set(id, node)
        return
      }

      dashRefs.current.delete(id)
    },
    []
  )

  const clearPendingReset = useCallback(() => {
    if (!resetTimer.current) return

    window.clearTimeout(resetTimer.current)
    resetTimer.current = null
  }, [])

  const setMouseToDash = useCallback(
    (id?: string) => {
      if (!id) {
        mouseY.set(Infinity)
        return
      }

      const node = dashRefs.current.get(id)
      if (!node) return

      const rect = node.getBoundingClientRect()
      mouseY.set(rect.top + rect.height / 2)
    },
    [mouseY]
  )

  const pulseDash = useCallback(
    (id?: string) => {
      setMouseToDash(id)
      clearPendingReset()

      if (!id || pointerInside.current) return

      resetTimer.current = window.setTimeout(() => {
        mouseY.set(Infinity)
        resetTimer.current = null
      }, SCROLL_IDLE_RESET_DELAY)
    },
    [clearPendingReset, mouseY, setMouseToDash]
  )

  const selectSection = useCallback(
    (id: string) => {
      const element = getSectionElement(id)
      if (!element) return

      element.scrollIntoView({
        behavior: shouldReduceMotion ? "auto" : "smooth",
        block: "start",
      })

      if (updateHash) window.history.replaceState(null, "", `#${id}`)
      setActiveId(id)
      pulseDash(id)
    },
    [pulseDash, shouldReduceMotion, updateHash]
  )

  useEffect(() => () => clearPendingReset(), [clearPendingReset])

  const nearestDash = (y: number) => {
    let nearest: string | undefined
    let shortest = Number.POSITIVE_INFINITY
    for (const [id, node] of dashRefs.current) {
      const rect = node.getBoundingClientRect()
      const distance = Math.abs(y - (rect.top + rect.height / 2))
      if (distance < shortest) {
        shortest = distance
        nearest = id
      }
    }
    return nearest
  }

  const clickDash = (id: string) => {
    if (Date.now() - scrubbedAt.current < SCRUB_CLICK_GUARD) return
    selectSection(id)
  }

  // keyboard focus swells a dash the way the pointer does
  const focusDash = (id: string) => {
    clearPendingReset()
    setMouseToDash(id)
  }

  const blurDash = () => {
    if (!pointerInside.current) mouseY.set(Infinity)
  }

  const onRailKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>("button")
    )
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const last = buttons.length - 1
    const next =
      event.key === "ArrowDown"
        ? Math.min(last, at + 1)
        : event.key === "ArrowUp"
          ? Math.max(0, at - 1)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : -1
    if (next === -1 || !buttons[next]) return
    event.preventDefault()
    buttons[next].focus()
  }

  // a ref callback runs once the page content is in the dom, before paint, and again when the sections change
  const detectKinds = useCallback(
    (node: HTMLElement | null) => {
      if (!node) return

      const kinds = sections.reduce<Record<string, SectionKind>>(
        (nextKinds, section) => {
          nextKinds[section.id] =
            section.kind || section.level
              ? getSectionKind(section)
              : getElementSectionKind(section.id) ?? getSectionKind(section)

          return nextKinds
        },
        {}
      )

      setDetectedKinds(kinds)
    },
    [sections]
  )

  useEffect(() => {
    if (!sections.length) return

    let frame = 0

    const updateActiveSection = () => {
      frame = 0

      const anchorY = window.innerHeight * activeOffset
      let nextActiveId = sections[0]?.id
      let shortestDistance = Number.POSITIVE_INFINITY

      for (const section of sections) {
        const element = getSectionElement(section.id)
        if (!element) continue

        const rect = element.getBoundingClientRect()
        const containsAnchor = rect.top <= anchorY && rect.bottom >= anchorY
        const distance = containsAnchor
          ? 0
          : Math.min(Math.abs(rect.top - anchorY), Math.abs(rect.bottom - anchorY))

        if (distance < shortestDistance) {
          shortestDistance = distance
          nextActiveId = section.id
        }
      }

      setActiveId(nextActiveId)

      if (!pointerInside.current) {
        pulseDash(nextActiveId)
      }
    }

    const scheduleUpdate = () => {
      if (frame) return
      frame = window.requestAnimationFrame(updateActiveSection)
    }

    const scrollParents = new Set<EventTarget>([window])

    for (const section of sections) {
      const element = getSectionElement(section.id)
      if (element) scrollParents.add(getScrollParent(element))
    }

    updateActiveSection()

    for (const parent of scrollParents) {
      parent.addEventListener("scroll", scheduleUpdate, { passive: true })
    }

    window.addEventListener("resize", scheduleUpdate)

    return () => {
      if (frame) window.cancelAnimationFrame(frame)

      for (const parent of scrollParents) {
        parent.removeEventListener("scroll", scheduleUpdate)
      }

      window.removeEventListener("resize", scheduleUpdate)
    }
  }, [activeOffset, pulseDash, sectionIds, sections])

  return (
    <nav
      ref={detectKinds}
      data-slot="proximity-sidebar"
      aria-label={label}
      className={cn(
        "flex h-full min-h-0 items-center",
        side === "left" ? "justify-start" : "justify-end",
        className
      )}
      style={{ "--proximity-inset": `${Math.max(0, inset)}px`, ...style } as React.CSSProperties}
      {...props}
    >
      <div
        data-slot="proximity-sidebar-rail"
        className={cn(
          // touch drags scrub along the rail instead of panning the page
          "new-home_minimap__dDggR mx-(--proximity-inset) flex touch-none flex-col",
          side === "right" ? "items-end" : "items-start"
        )}
        onKeyDown={onRailKeyDown}
        onPointerDown={(event) => {
          // touch and pen scrub: the dash under the finger swells, and lifting the finger jumps there
          if (event.pointerType === "mouse") return
          scrubPointer.current = event.pointerId
          event.currentTarget.setPointerCapture?.(event.pointerId)
          clearPendingReset()
          pointerInside.current = true
          mouseY.set(event.clientY)
        }}
        onPointerMove={(event) => {
          clearPendingReset()
          pointerInside.current = true
          mouseY.set(event.clientY)
        }}
        onPointerUp={(event) => {
          if (scrubPointer.current !== event.pointerId) return
          scrubPointer.current = null
          pointerInside.current = false
          const id = nearestDash(event.clientY)
          if (!id) {
            mouseY.set(Infinity)
            return
          }
          scrubbedAt.current = Date.now()
          selectSection(id)
        }}
        onPointerCancel={() => {
          scrubPointer.current = null
          pointerInside.current = false
          mouseY.set(Infinity)
        }}
        onPointerLeave={() => {
          // a scrub keeps its capture, so only a finished pointer resets the rail
          if (scrubPointer.current !== null) return
          pointerInside.current = false
          if (Date.now() - scrubbedAt.current > SCRUB_CLICK_GUARD) mouseY.set(Infinity)
        }}
      >
        {sections.map((section) => (
          <Dash
            key={section.id}
            active={section.id === activeId}
            mouseY={mouseY}
            onSelect={clickDash}
            onFocusDash={focusDash}
            onBlurDash={blurDash}
            registerDash={registerDash}
            section={section}
            sectionKind={detectedKinds[section.id] ?? getSectionKind(section)}
            side={side}
            length={length}
            pitch={pitch}
            thickness={weight}
            dashColor={custom(dashColor)}
            activeColor={custom(activeColor)}
            reach={reach}
            dashLabel={dashLabel}
          />
        ))}
      </div>
    </nav>
  )
}

export default ProximitySidebar
