"use client";

import * as React from "react";
import { useTheme } from "next-themes";
import { cn } from "@/lib/utils";

const SVG_NS = "http://www.w3.org/2000/svg";

function createSvgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
  parent: Element | null = null
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    node.setAttribute(key, String(value));
  }
  if (parent) parent.appendChild(node);
  return node;
}

function setGradientStops(
  grad: SVGLinearGradientElement,
  stops: ReadonlyArray<readonly [string, string, string]>
) {
  grad.innerHTML = "";
  for (const [offset, color, opacity] of stops) {
    createSvgEl("stop", { offset, "stop-color": color, "stop-opacity": opacity }, grad);
  }
}

interface EmberSpec {
  x0: number;
  y0: number;
  r: number;
  dx: number;
  rise: number;
  speed: number;
  phase: number;
  kind: "near" | "mote" | "slash";
}

const EMBER_SPECS: ReadonlyArray<EmberSpec> = [
  // Near crisp sparks
  { x0: 44, y0: 46, r: 1.45, dx: 4.5, rise: 34, speed: 0.19, phase: 0.04, kind: "near" },
  { x0: 66, y0: 30, r: 1.65, dx: 8.0, rise: 38, speed: 0.16, phase: 0.22, kind: "near" },
  { x0: 84, y0: 46, r: 1.35, dx: 6.2, rise: 32, speed: 0.21, phase: 0.44, kind: "near" },
  { x0: 54, y0: 39, r: 1.25, dx: 4.0, rise: 36, speed: 0.18, phase: 0.63, kind: "near" },
  { x0: 75, y0: 34, r: 1.3, dx: 7.2, rise: 35, speed: 0.2, phase: 0.81, kind: "near" },
  { x0: 35, y0: 48, r: 1.15, dx: -2.0, rise: 30, speed: 0.22, phase: 0.93, kind: "near" },
  // Mid curling ash motes
  { x0: 28, y0: 60, r: 0.95, dx: -3.5, rise: 38, speed: 0.13, phase: 0.12, kind: "mote" },
  { x0: 93, y0: 56, r: 0.95, dx: 5.0, rise: 36, speed: 0.14, phase: 0.35, kind: "mote" },
  { x0: 50, y0: 28, r: 0.85, dx: 5.5, rise: 30, speed: 0.12, phase: 0.56, kind: "mote" },
  { x0: 80, y0: 38, r: 0.9, dx: 6.8, rise: 34, speed: 0.15, phase: 0.75, kind: "mote" },
  { x0: 60, y0: 25, r: 0.8, dx: 3.8, rise: 26, speed: 0.13, phase: 0.9, kind: "mote" },
  // Slash-origin sparks peeling subtly from the twin Bitter claw tips
  { x0: 61.5, y0: 62.0, r: 1.15, dx: 6.0, rise: 28, speed: 0.23, phase: 0.18, kind: "slash" },
  { x0: 65.0, y0: 74.5, r: 1.05, dx: 7.0, rise: 26, speed: 0.2, phase: 0.54, kind: "slash" },
  { x0: 46.0, y0: 73.0, r: 0.95, dx: 4.5, rise: 24, speed: 0.24, phase: 0.83, kind: "slash" },
];

const WISP_CONFIGS = [
  { x0: 78.0, y0: 21.5, dx: 8.5, dy: 16.0, speed: 0.2, phase: 0.0, scale: 1.0, amp: 4.2, maxA: 0.74 },
  { x0: 71.0, y0: 25.0, dx: 6.5, dy: 15.0, speed: 0.18, phase: 0.48, scale: 0.78, amp: 3.6, maxA: 0.56 },
  { x0: 31.5, y0: 40.5, dx: -3.0, dy: 14.0, speed: 0.19, phase: 0.26, scale: 0.74, amp: 3.2, maxA: 0.52 },
  { x0: 95.5, y0: 44.5, dx: 5.5, dy: 13.5, speed: 0.21, phase: 0.72, scale: 0.7, amp: 3.4, maxA: 0.48 },
] as const;

export interface KatanaObsidianEmblemProps {
  size?: number;
  speed?: number;
  className?: string;
}

/**
 * 4x-Detail Katana Obsidian Claw Emblem (~28 coordinated micro-layers).
 * Smoked Obsidian finish with Bitter AI's signature 37° twin claw gashes & brushed-titanium fangs.
 */
export function KatanaObsidianEmblem({
  size = 92,
  speed = 0.9,
  className,
}: KatanaObsidianEmblemProps) {
  const svgRef = React.useRef<SVGSVGElement | null>(null);
  const rawId = React.useId();
  const uid = React.useMemo(() => rawId.replace(/[^a-zA-Z0-9_-]/g, ""), [rawId]);
  const { resolvedTheme } = useTheme();
  const surfaceRef = React.useRef<"dark" | "light">("dark");
  const applyStyleRef = React.useRef<((surface: "dark" | "light") => void) | null>(null);

  React.useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;

    svg.innerHTML = "";
    const defs = createSvgEl("defs", {}, svg);

    const fBloom = createSvgEl(
      "filter",
      { id: `bl-${uid}`, x: "-30%", y: "-30%", width: "160%", height: "160%" },
      defs
    );
    createSvgEl("feGaussianBlur", { stdDeviation: "1.75", result: "b" }, fBloom);
    const bm = createSvgEl("feMerge", {}, fBloom);
    createSvgEl("feMergeNode", { in: "b" }, bm);
    createSvgEl("feMergeNode", { in: "SourceGraphic" }, bm);

    const fFloor = createSvgEl(
      "filter",
      { id: `fl-${uid}`, x: "-45%", y: "-45%", width: "190%", height: "190%" },
      defs
    );
    createSvgEl("feGaussianBlur", { stdDeviation: "7.5" }, fFloor);

    const fVeil = createSvgEl(
      "filter",
      { id: `vl-${uid}`, x: "-35%", y: "-35%", width: "170%", height: "170%" },
      defs
    );
    createSvgEl("feGaussianBlur", { stdDeviation: "1.6" }, fVeil);

    const fPin = createSvgEl(
      "filter",
      { id: `pn-${uid}`, x: "-80%", y: "-80%", width: "260%", height: "260%" },
      defs
    );
    createSvgEl("feGaussianBlur", { stdDeviation: "1.3", result: "pb" }, fPin);
    const pm = createSvgEl("feMerge", {}, fPin);
    createSvgEl("feMergeNode", { in: "pb" }, pm);
    createSvgEl("feMergeNode", { in: "SourceGraphic" }, pm);

    const gMain = createSvgEl("linearGradient", { id: `gm-${uid}`, x1: "0.20", y1: "1", x2: "0.86", y2: "0" }, defs);
    const gSide = createSvgEl("linearGradient", { id: `gs-${uid}`, x1: "0.28", y1: "1", x2: "0.72", y2: "0" }, defs);
    const gSub = createSvgEl("linearGradient", { id: `gsub-${uid}`, x1: "0.35", y1: "1", x2: "0.68", y2: "0" }, defs);
    const gCore = createSvgEl("linearGradient", { id: `gc-${uid}`, x1: "0.25", y1: "1", x2: "0.75", y2: "0" }, defs);
    const gConv = createSvgEl("linearGradient", { id: `gcv-${uid}`, x1: "0.2", y1: "1", x2: "0.8", y2: "0" }, defs);
    const gSpine = createSvgEl("linearGradient", { id: `gsp-${uid}`, x1: "0.2", y1: "1", x2: "0.8", y2: "0" }, defs);
    const gVeilA = createSvgEl("linearGradient", { id: `gva-${uid}`, x1: "0.3", y1: "1", x2: "0.7", y2: "0" }, defs);
    const gVeilB = createSvgEl("linearGradient", { id: `gvb-${uid}`, x1: "0.6", y1: "1", x2: "0.3", y2: "0" }, defs);
    const gFang = createSvgEl("linearGradient", { id: `gf-${uid}`, x1: "0", y1: "1", x2: "1", y2: "0" }, defs);
    const gSheen1 = createSvgEl(
      "linearGradient",
      { id: `gsh1-${uid}`, gradientUnits: "userSpaceOnUse", x1: "0", y1: "105", x2: "70", y2: "60" },
      defs
    );
    const gSheen2 = createSvgEl(
      "linearGradient",
      { id: `gsh2-${uid}`, gradientUnits: "userSpaceOnUse", x1: "0", y1: "115", x2: "70", y2: "72" },
      defs
    );

    for (const gs of [gSheen1, gSheen2]) {
      setGradientStops(gs, [
        ["0%", "#ffffff", "0"],
        ["42%", "#ffffff", "0"],
        ["50%", "#ffffff", "0.96"],
        ["58%", "#ffffff", "0"],
        ["100%", "#ffffff", "0"],
      ]);
    }

    // Authentic Bitter AI Twin 37° Claw Mask
    const mask = createSvgEl("mask", { id: `mk-${uid}` }, defs);
    createSvgEl("rect", { x: "-45", y: "-45", width: "210", height: "220", fill: "white" }, mask);
    const maskCuts = createSvgEl("g", {}, mask);
    createSvgEl("path", { d: "M 11.4 95.8 L 63.8 60.8 L 19.6 102.0 Z", fill: "black" }, maskCuts);
    createSvgEl("path", { d: "M 14.8 108.0 L 67.4 73.4 L 23.0 114.2 Z", fill: "black" }, maskCuts);

    // Clip path for internal convection currents
    const plumeClip = createSvgEl("clipPath", { id: `pc-${uid}` }, defs);
    const plumeClipPath = createSvgEl("path", {}, plumeClip);

    // Floor hearth shadow + thermal halo
    const floorShadow = createSvgEl(
      "ellipse",
      { cx: "58", cy: "107.5", rx: "26", ry: "5.5", filter: `url(#fl-${uid})` },
      svg
    );
    const floorAura = createSvgEl(
      "ellipse",
      { cx: "58", cy: "103.5", rx: "31", ry: "10.5", filter: `url(#fl-${uid})` },
      svg
    );

    const flameGroup = createSvgEl("g", { mask: `url(#mk-${uid})` }, svg);
    const veilA = createSvgEl("path", { fill: `url(#gva-${uid})`, filter: `url(#vl-${uid})` }, flameGroup);
    const veilB = createSvgEl("path", { fill: `url(#gvb-${uid})`, filter: `url(#vl-${uid})` }, flameGroup);

    const mainCluster = createSvgEl("g", { filter: `url(#bl-${uid})` }, flameGroup);
    const subLickL = createSvgEl("path", { fill: `url(#gsub-${uid})` }, mainCluster);
    const subLickR = createSvgEl("path", { fill: `url(#gsub-${uid})` }, mainCluster);
    const rightTail = createSvgEl("path", { fill: `url(#gs-${uid})` }, mainCluster);
    const mainPlume = createSvgEl("path", { fill: `url(#gm-${uid})` }, mainCluster);
    const leftScythe = createSvgEl("path", { fill: `url(#gs-${uid})` }, mainCluster);

    const rightCore = createSvgEl("path", { fill: `url(#gc-${uid})` }, mainCluster);
    const centerCore = createSvgEl("path", { fill: `url(#gc-${uid})` }, mainCluster);
    const leftCore = createSvgEl("path", { fill: `url(#gc-${uid})` }, mainCluster);

    const convGroup = createSvgEl("g", { "clip-path": `url(#pc-${uid})` }, mainCluster);
    const convRibbon1 = createSvgEl(
      "path",
      { fill: "none", stroke: `url(#gcv-${uid})`, "stroke-width": "2.2", "stroke-linecap": "round" },
      convGroup
    );
    const convRibbon2 = createSvgEl(
      "path",
      { fill: "none", stroke: `url(#gcv-${uid})`, "stroke-width": "1.4", "stroke-linecap": "round" },
      convGroup
    );

    const spinePrimary = createSvgEl("path", { fill: "none", "stroke-linecap": "round" }, mainCluster);
    const spineSecondary = createSvgEl("path", { fill: "none", "stroke-linecap": "round" }, mainCluster);
    const rimSpecular = createSvgEl("path", { fill: "none", "stroke-linecap": "round" }, mainCluster);

    // Sculpted 3D Bitter Claw Assembly
    const clawGroup = createSvgEl("g", {}, svg);
    const gapAura1 = createSvgEl(
      "path",
      { d: "M 25.0 95.0 L 62.0 61.8", fill: "none", "stroke-width": "2.1", "stroke-linecap": "round", filter: `url(#pn-${uid})` },
      clawGroup
    );
    const gapAura2 = createSvgEl(
      "path",
      { d: "M 28.4 107.0 L 65.6 74.4", fill: "none", "stroke-width": "1.9", "stroke-linecap": "round", filter: `url(#pn-${uid})` },
      clawGroup
    );
    const lowerWall1 = createSvgEl(
      "path",
      { d: "M 26.0 96.4 L 62.6 62.0", fill: "none", "stroke-width": "1.25", "stroke-linecap": "round" },
      clawGroup
    );
    const lowerWall2 = createSvgEl(
      "path",
      { d: "M 29.4 108.4 L 66.2 74.6", fill: "none", "stroke-width": "1.15", "stroke-linecap": "round" },
      clawGroup
    );
    createSvgEl("path", { d: "M 10.2 95.0 L 35.2 75.4 L 32.6 81.2 Z", fill: `url(#gf-${uid})` }, clawGroup);
    createSvgEl("path", { d: "M 13.6 107.2 L 39.0 87.4 L 36.4 93.2 Z", fill: `url(#gf-${uid})` }, clawGroup);
    const upperBevel = createSvgEl(
      "path",
      { d: "M 11.0 94.5 L 62.4 61.6", fill: "none", "stroke-linecap": "round" },
      clawGroup
    );
    const lowerBevel = createSvgEl(
      "path",
      { d: "M 14.4 106.7 L 66.0 74.2", fill: "none", "stroke-linecap": "round" },
      clawGroup
    );
    const upperSheen = createSvgEl(
      "path",
      { d: "M 11.0 94.5 L 62.4 61.6", fill: "none", stroke: `url(#gsh1-${uid})`, "stroke-width": "1.75", "stroke-linecap": "round" },
      clawGroup
    );
    const lowerSheen = createSvgEl(
      "path",
      { d: "M 14.4 106.7 L 66.0 74.2", fill: "none", stroke: `url(#gsh2-${uid})`, "stroke-width": "1.55", "stroke-linecap": "round" },
      clawGroup
    );
    const tipSpark1 = createSvgEl(
      "circle",
      { cx: "62.6", cy: "61.5", r: "1.35", filter: `url(#pn-${uid})` },
      clawGroup
    );
    const tipSpark2 = createSvgEl(
      "circle",
      { cx: "66.1", cy: "74.1", r: "1.20", filter: `url(#pn-${uid})` },
      clawGroup
    );

    // 4 detached calligraphic wisps + 14 layered micro-embers
    const atmosGroup = createSvgEl("g", {}, svg);
    const wisps = [0, 1, 2, 3].map(() => createSvgEl("path", { fill: `url(#gsp-${uid})` }, atmosGroup));
    const embers = EMBER_SPECS.map((spec) => ({
      ...spec,
      node: createSvgEl("circle", { cx: spec.x0, cy: spec.y0, r: spec.r, opacity: "0" }, atmosGroup),
    }));

    const applyStyle = (surface: "dark" | "light") => {
      surfaceRef.current = surface;
      const isLight = surface === "light";

      if (!isLight) {
        setGradientStops(gMain, [
          ["0%", "#070709", "1"],
          ["38%", "#202026", "0.98"],
          ["74%", "#686875", "0.94"],
          ["94%", "#d8d8e2", "0.88"],
          ["100%", "#f4f4f8", "0.82"],
        ]);
        setGradientStops(gSide, [
          ["0%", "#0c0c0f", "0.97"],
          ["48%", "#2f2f37", "0.93"],
          ["84%", "#7c7c89", "0.84"],
          ["100%", "#d0d0da", "0.68"],
        ]);
        setGradientStops(gSub, [
          ["0%", "#121216", "0.85"],
          ["60%", "#4a4a55", "0.72"],
          ["100%", "#d4d4de", "0.52"],
        ]);
        setGradientStops(gCore, [
          ["0%", "#030304", "0.88"],
          ["46%", "#4c4c56", "0.44"],
          ["84%", "#ececf2", "0.36"],
          ["100%", "#ffffff", "0.0"],
        ]);
        setGradientStops(gConv, [
          ["0%", "#ffffff", "0.0"],
          ["40%", "#d4d4de", "0.26"],
          ["82%", "#ffffff", "0.18"],
          ["100%", "#ffffff", "0.0"],
        ]);
        setGradientStops(gSpine, [
          ["0%", "#71717a", "0.0"],
          ["45%", "#d4d4dc", "0.44"],
          ["100%", "#ffffff", "0.82"],
        ]);
        setGradientStops(gVeilA, [
          ["0%", "#3f3f46", "0.24"],
          ["60%", "#a1a1aa", "0.24"],
          ["100%", "#ffffff", "0.0"],
        ]);
        setGradientStops(gVeilB, [
          ["0%", "#27272a", "0.20"],
          ["65%", "#9494a0", "0.20"],
          ["100%", "#ffffff", "0.0"],
        ]);
        setGradientStops(gFang, [
          ["0%", "#ffffff", "0.98"],
          ["36%", "#d4d4de", "0.92"],
          ["72%", "#52525c", "0.68"],
          ["100%", "#18181b", "0.0"],
        ]);

        for (const p of [mainPlume, leftScythe, rightTail]) {
          p.setAttribute("stroke", "rgba(244,244,248,0.26)");
          p.setAttribute("stroke-width", "0.86");
        }
        spinePrimary.setAttribute("stroke", `url(#gsp-${uid})`);
        spinePrimary.setAttribute("stroke-width", "1.10");
        spineSecondary.setAttribute("stroke", `url(#gsp-${uid})`);
        spineSecondary.setAttribute("stroke-width", "0.72");
        rimSpecular.setAttribute("stroke", "rgba(244,244,250,0.48)");
        rimSpecular.setAttribute("stroke-width", "1.05");

        floorShadow.setAttribute("fill", "rgba(0,0,0,0.55)");
        floorAura.setAttribute("fill", "rgba(218,218,226,0.16)");
        gapAura1.setAttribute("stroke", "rgba(244,244,250,0.22)");
        gapAura2.setAttribute("stroke", "rgba(244,244,250,0.18)");
        lowerWall1.setAttribute("stroke", "rgba(0,0,0,0.70)");
        lowerWall2.setAttribute("stroke", "rgba(0,0,0,0.64)");
        upperBevel.setAttribute("stroke", "rgba(244,244,248,0.64)");
        lowerBevel.setAttribute("stroke", "rgba(244,244,248,0.54)");
        upperBevel.setAttribute("stroke-width", "0.92");
        lowerBevel.setAttribute("stroke-width", "0.84");
        tipSpark1.setAttribute("fill", "#ffffff");
        tipSpark2.setAttribute("fill", "#e4e4ec");

        for (const em of embers) {
          em.node.setAttribute(
            "fill",
            em.kind === "slash" ? "#ffffff" : em.kind === "mote" ? "#a1a1aa" : "#e4e4ec"
          );
        }
      } else {
        setGradientStops(gMain, [
          ["0%", "#070709", "1"],
          ["48%", "#232329", "0.97"],
          ["84%", "#52525c", "0.90"],
          ["100%", "#787885", "0.72"],
        ]);
        setGradientStops(gSide, [
          ["0%", "#0c0c0f", "0.97"],
          ["58%", "#303038", "0.91"],
          ["100%", "#686874", "0.62"],
        ]);
        setGradientStops(gSub, [
          ["0%", "#141418", "0.82"],
          ["65%", "#484852", "0.68"],
          ["100%", "#71717a", "0.45"],
        ]);
        setGradientStops(gCore, [
          ["0%", "#000000", "0.80"],
          ["62%", "#3f3f46", "0.34"],
          ["100%", "#a1a1aa", "0.0"],
        ]);
        setGradientStops(gConv, [
          ["0%", "#ffffff", "0.0"],
          ["45%", "#a1a1aa", "0.24"],
          ["100%", "#ffffff", "0.0"],
        ]);
        setGradientStops(gSpine, [
          ["0%", "#27272a", "0.0"],
          ["50%", "#52525b", "0.32"],
          ["100%", "#d4d4d8", "0.58"],
        ]);
        setGradientStops(gVeilA, [
          ["0%", "#27272a", "0.22"],
          ["100%", "#71717a", "0.0"],
        ]);
        setGradientStops(gVeilB, [
          ["0%", "#3f3f46", "0.18"],
          ["100%", "#71717a", "0.0"],
        ]);
        setGradientStops(gFang, [
          ["0%", "#050506", "0.98"],
          ["46%", "#27272d", "0.90"],
          ["82%", "#52525b", "0.54"],
          ["100%", "#18181b", "0.0"],
        ]);

        for (const p of [mainPlume, leftScythe, rightTail]) {
          p.setAttribute("stroke", "rgba(9,9,11,0.18)");
          p.setAttribute("stroke-width", "0.8");
        }
        spinePrimary.setAttribute("stroke", `url(#gsp-${uid})`);
        spinePrimary.setAttribute("stroke-width", "1.05");
        spineSecondary.setAttribute("stroke", `url(#gsp-${uid})`);
        spineSecondary.setAttribute("stroke-width", "0.65");
        rimSpecular.setAttribute("stroke", "rgba(255,255,255,0.45)");
        rimSpecular.setAttribute("stroke-width", "0.9");

        floorShadow.setAttribute("fill", "rgba(0,0,0,0.18)");
        floorAura.setAttribute("fill", "rgba(24,24,27,0.13)");
        gapAura1.setAttribute("stroke", "rgba(255,255,255,0.32)");
        gapAura2.setAttribute("stroke", "rgba(255,255,255,0.26)");
        lowerWall1.setAttribute("stroke", "rgba(0,0,0,0.45)");
        lowerWall2.setAttribute("stroke", "rgba(0,0,0,0.40)");
        upperBevel.setAttribute("stroke", "rgba(255,255,255,0.72)");
        lowerBevel.setAttribute("stroke", "rgba(255,255,255,0.62)");
        upperBevel.setAttribute("stroke-width", "0.95");
        lowerBevel.setAttribute("stroke-width", "0.85");
        tipSpark1.setAttribute("fill", "#ffffff");
        tipSpark2.setAttribute("fill", "#e4e4e7");

        for (const em of embers) {
          em.node.setAttribute("fill", em.kind === "mote" ? "#52525b" : "#18181b");
        }
      }
    };

    applyStyleRef.current = applyStyle;
    const initialIsLight =
      typeof document !== "undefined" && !document.documentElement.classList.contains("dark");
    applyStyle(initialIsLight ? "light" : "dark");

    const h3 = (t: number, ph: number) =>
      Math.sin(t + ph) * 0.56 +
      Math.sin(t * 1.72 + ph * 1.3) * 0.3 +
      Math.sin(t * 2.68 - ph * 0.7) * 0.14;

    const updateSheen = (
      grad: SVGLinearGradientElement,
      pathNode: SVGPathElement,
      globalT: number,
      offsetSec: number,
      mult: number
    ) => {
      const cyc = ((globalT + offsetSec) % 4.4) / 4.4;
      if (cyc < 0.32) {
        const p = cyc / 0.32;
        const ease = p * p * (3 - 2 * p);
        const xS = -18 + ease * 90;
        const yS = 118 - ease * 60;
        grad.setAttribute("x1", (xS - 16).toFixed(1));
        grad.setAttribute("y1", (yS + 10.5).toFixed(1));
        grad.setAttribute("x2", (xS + 16).toFixed(1));
        grad.setAttribute("y2", (yS - 10.5).toFixed(1));
        const op =
          Math.sin(p * Math.PI) * (surfaceRef.current === "light" ? 0.58 : 0.9) * mult;
        pathNode.setAttribute("opacity", op.toFixed(3));
      } else {
        pathNode.setAttribute("opacity", "0");
      }
    };

    let rafId = 0;
    let virtualTime = 0;
    let lastTs: number | null = null;

    const renderFrame = (globalT: number) => {
      const s = globalT * 0.85;

      const wBase = h3(s * 1.16, 0.0);
      const wMid = h3(s * 1.16, -0.58);
      const wTip = h3(s * 1.16, -1.18);
      const brC = Math.sin(s * 0.94 + 0.3) * 0.64 + Math.sin(s * 1.58) * 0.36;

      const wL = h3(s * 1.1, 1.45);
      const tL = h3(s * 1.1, 0.7);
      const brL = Math.sin(s * 0.88 + 1.9) * 0.65 + Math.sin(s * 1.5 + 0.4) * 0.35;

      const wR = h3(s * 1.06, 2.85);
      const tR = h3(s * 1.06, 2.05);
      const brR = Math.sin(s * 0.86 + 3.1) * 0.65 + Math.sin(s * 1.46 + 1.2) * 0.35;

      const tipX = 77.8 + wTip * 4.8;
      const tipY = 20.0 + brC * 4.0;
      const mainD = [
        `M 54.5 106.5`,
        `C 31.0 105.0, 26.5 82.0, ${(36.5 + wBase * 1.8).toFixed(1)} 62.5`,
        `C ${(45.5 + wMid * 3.0).toFixed(1)} 45.0, ${(59.5 + wMid * 3.8).toFixed(1)} 37.5, ${tipX.toFixed(1)} ${tipY.toFixed(1)}`,
        `C ${(72.2 + wTip * 3.0).toFixed(1)} 41.5, ${(84.8 + wMid * 2.8).toFixed(1)} 57.5, ${(84.2 + wBase * 1.5).toFixed(1)} 78.5`,
        `C 83.6 96.0, 72.5 106.8, 54.5 106.5 Z`,
      ].join(" ");
      mainPlume.setAttribute("d", mainD);
      plumeClipPath.setAttribute("d", mainD);

      const lTipX = 30.8 + tL * 3.8;
      const lTipY = 41.0 + brL * 3.6;
      leftScythe.setAttribute(
        "d",
        [
          `M 43.0 104.5`,
          `C 25.5 101.0, 22.0 80.5, ${(25.8 + wL * 1.7).toFixed(1)} 63.0`,
          `C ${(27.5 + wL * 2.4).toFixed(1)} 54.0, ${(27.5 + tL * 2.6).toFixed(1)} 47.5, ${lTipX.toFixed(1)} ${lTipY.toFixed(1)}`,
          `C ${(39.0 + wL * 2.2).toFixed(1)} 53.5, 47.5 67.5, 52.0 84.5`,
          `C 54.5 95.5, 50.8 104.5, 43.0 104.5 Z`,
        ].join(" ")
      );

      const rTipX = 95.8 + tR * 3.8;
      const rTipY = 45.0 + brR * 3.6;
      rightTail.setAttribute(
        "d",
        [
          `M 66.5 105.2`,
          `C 84.5 103.5, 92.5 87.5, ${(92.0 + wR * 1.9).toFixed(1)} 70.5`,
          `C ${(91.8 + wR * 2.4).toFixed(1)} 60.5, ${(93.5 + tR * 2.6).toFixed(1)} 52.5, ${rTipX.toFixed(1)} ${rTipY.toFixed(1)}`,
          `C ${(83.2 + wR * 2.0).toFixed(1)} 56.5, 76.0 69.5, 71.5 84.5`,
          `C 68.5 94.5, 60.5 105.5, 66.5 105.2 Z`,
        ].join(" ")
      );

      const sL = Math.sin(s * 1.48 + 0.8);
      const sR = Math.sin(s * 1.42 + 2.6);
      subLickL.setAttribute(
        "d",
        `M 42 74 C 34 62, ${(34 + sL * 2.4).toFixed(1)} 46, ${(41.5 + sL * 3.8).toFixed(1)} ${(33.5 + brL * 3.2).toFixed(1)} C ${(45 + sL * 2.0).toFixed(1)} 46, 48 60, 49 74 Z`
      );
      subLickR.setAttribute(
        "d",
        `M 76 76 C 84 64, ${(87 + sR * 2.4).toFixed(1)} 49, ${(86.5 + sR * 3.6).toFixed(1)} ${(35.5 + brR * 3.4).toFixed(1)} C ${(80 + sR * 2.0).toFixed(1)} 48, 76 62, 74 76 Z`
      );

      centerCore.setAttribute(
        "d",
        [
          `M 56.5 101.5`,
          `C 43.5 97.5, 43.0 79.5, ${(51.5 + wMid * 2.4).toFixed(1)} 63.0`,
          `C ${(58.5 + wMid * 2.8).toFixed(1)} 50.5, ${(66.5 + wTip * 3.2).toFixed(1)} 44.5, ${(72.2 + wTip * 3.8).toFixed(1)} ${(35.0 + brC * 3.2).toFixed(1)}`,
          `C ${(69.5 + wMid * 2.4).toFixed(1)} 53.5, ${(74.5 + wBase * 1.7).toFixed(1)} 70.5, 71.5 86.5`,
          `C 69.5 96.5, 63.0 102.2, 56.5 101.5 Z`,
        ].join(" ")
      );

      leftCore.setAttribute(
        "d",
        [
          `M 43.5 99.5`,
          `C 34.5 96.5, 33.5 82.0, ${(35.2 + wL * 1.7).toFixed(1)} 69.5`,
          `C ${(36.2 + tL * 1.9).toFixed(1)} 62.0, ${(36.0 + tL * 2.1).toFixed(1)} 58.0, ${(36.5 + tL * 2.5).toFixed(1)} ${(54.0 + brL * 2.5).toFixed(1)}`,
          `C 42.5 63.0, 46.5 74.5, 48.0 87.5`,
          `C 49.0 95.0, 47.0 99.8, 43.5 99.5 Z`,
        ].join(" ")
      );

      rightCore.setAttribute(
        "d",
        [
          `M 69.5 99.8`,
          `C 79.5 97.5, 83.5 85.0, ${(83.2 + wR * 1.7).toFixed(1)} 73.0`,
          `C ${(83.2 + tR * 1.9).toFixed(1)} 66.0, ${(84.5 + tR * 2.1).toFixed(1)} 61.0, ${(86.0 + tR * 2.5).toFixed(1)} ${(57.0 + brR * 2.5).toFixed(1)}`,
          `C 78.5 65.5, 74.0 75.5, 71.5 87.0`,
          `C 69.8 94.5, 65.5 100.2, 69.5 99.8 Z`,
        ].join(" ")
      );

      const cv1 = (s * 0.28) % 1;
      const cvY1 = 100 - cv1 * 68;
      convRibbon1.setAttribute("opacity", (Math.sin(cv1 * Math.PI) * 0.72).toFixed(3));
      convRibbon1.setAttribute(
        "d",
        `M ${(48 + cv1 * 12).toFixed(1)} ${(cvY1 + 16).toFixed(1)} Q ${(58 + wMid * 3 + cv1 * 8).toFixed(1)} ${(cvY1 + 4).toFixed(1)}, ${(55 + wTip * 3.5 + cv1 * 18).toFixed(1)} ${(cvY1 - 12).toFixed(1)}`
      );

      const cv2 = (s * 0.28 + 0.5) % 1;
      const cvY2 = 102 - cv2 * 66;
      convRibbon2.setAttribute("opacity", (Math.sin(cv2 * Math.PI) * 0.62).toFixed(3));
      convRibbon2.setAttribute(
        "d",
        `M ${(64 + cv2 * 6).toFixed(1)} ${(cvY2 + 15).toFixed(1)} Q ${(58 - wMid * 2.5 + cv2 * 10).toFixed(1)} ${(cvY2 + 2).toFixed(1)}, ${(64 + wTip * 3 + cv2 * 12).toFixed(1)} ${(cvY2 - 12).toFixed(1)}`
      );

      spinePrimary.setAttribute(
        "d",
        `M 58.0 94.5 C 52.5 81.5, ${(55.5 + wMid * 2.4).toFixed(1)} 66.5, ${(63.5 + wMid * 3.0).toFixed(1)} 52.0 C ${(67.5 + wTip * 3.2).toFixed(1)} 44.5, ${(71.5 + wTip * 4.0).toFixed(1)} 38.5, ${(75.0 + wTip * 4.4).toFixed(1)} ${(28.0 + brC * 3.4).toFixed(1)}`
      );
      spineSecondary.setAttribute(
        "d",
        `M 64.5 92.0 C 66.5 79.0, ${(68.0 + wMid * 1.8).toFixed(1)} 66.0, ${(72.5 + wTip * 2.6).toFixed(1)} 52.0 C ${(74.8 + wTip * 3.0).toFixed(1)} 44.5, ${(75.5 + wTip * 3.6).toFixed(1)} 39.0, ${(76.8 + wTip * 4.2).toFixed(1)} ${(31.0 + brC * 3.0).toFixed(1)}`
      );
      spineSecondary.setAttribute("opacity", (0.35 + (brC + 1) * 0.22).toFixed(3));

      rimSpecular.setAttribute(
        "d",
        `M ${(72.2 + wTip * 3.0).toFixed(1)} 41.5 C ${(81.5 + wMid * 2.6).toFixed(1)} 52.5, ${(84.8 + wMid * 2.4).toFixed(1)} 64.5, ${(84.2 + wBase * 1.5).toFixed(1)} 78.5`
      );
      rimSpecular.setAttribute("opacity", (0.32 + (wMid + 1) * 0.24).toFixed(3));

      const vA = Math.sin(s * 0.9 - 1.1) * 5.6;
      const vB = Math.sin(s * 0.82 + 1.8) * 5.2;
      veilA.setAttribute(
        "d",
        `M 58 92 C 45 76, ${(51 + vA * 0.6).toFixed(1)} 51, ${(69 + vA).toFixed(1)} ${(15 + Math.cos(s * 0.92) * 4.4).toFixed(1)} C ${(76 + vA * 0.7).toFixed(1)} 39, 82 64, 74 90 Z`
      );
      veilB.setAttribute(
        "d",
        `M 54 94 C 38 78, ${(38 + vB * 0.6).toFixed(1)} 56, ${(48 + vB).toFixed(1)} ${(22 + Math.sin(s * 0.86) * 4.0).toFixed(1)} C ${(56 + vB * 0.6).toFixed(1)} 46, 62 68, 60 92 Z`
      );

      const cDx = wL * 0.42;
      const cDy = brC * 0.52;
      const xf = `translate(${cDx.toFixed(2)}, ${cDy.toFixed(2)})`;
      maskCuts.setAttribute("transform", xf);
      clawGroup.setAttribute("transform", xf);

      gFang.setAttribute("x2", (0.95 + wMid * 0.14).toFixed(2));
      gFang.setAttribute("y2", (0.05 + brC * 0.12).toFixed(2));
      gapAura1.setAttribute("opacity", (0.45 + (brC + 1) * 0.28).toFixed(3));
      gapAura2.setAttribute("opacity", (0.38 + (brL + 1) * 0.24).toFixed(3));

      updateSheen(gSheen1, upperSheen, globalT, 0, 1.0);
      updateSheen(gSheen2, lowerSheen, globalT, 4.12, 0.85);

      const sp1 = Math.pow((Math.sin(s * 2.1 + 0.4) + 1) * 0.5, 2.2);
      const sp2 = Math.pow((Math.sin(s * 1.9 + 2.3) + 1) * 0.5, 2.2);
      tipSpark1.setAttribute("opacity", (0.18 + sp1 * 0.72).toFixed(3));
      tipSpark1.setAttribute("r", (0.9 + sp1 * 0.75).toFixed(2));
      tipSpark2.setAttribute("opacity", (0.15 + sp2 * 0.65).toFixed(3));
      tipSpark2.setAttribute("r", (0.8 + sp2 * 0.65).toFixed(2));

      WISP_CONFIGS.forEach((wc, idx) => {
        const wp = (s * wc.speed + wc.phase) % 1;
        const wa = Math.sin(wp * Math.PI) * wc.maxA;
        const wx = wc.x0 + Math.sin(wp * Math.PI * 2 + wc.phase * 6) * wc.amp + wp * wc.dx;
        const wy = wc.y0 - wp * wc.dy;
        const sc = wc.scale * (0.75 + (1 - wp) * 0.4);
        wisps[idx].setAttribute("opacity", wa.toFixed(3));
        wisps[idx].setAttribute(
          "d",
          `M ${(wx - 2.6 * sc).toFixed(1)} ${(wy + 7.4 * sc).toFixed(1)} Q ${(wx + 3.8 * sc).toFixed(1)} ${(wy + 1.4 * sc).toFixed(1)}, ${(wx + 1.4 * sc).toFixed(1)} ${(wy - 6.0 * sc).toFixed(1)} Q ${(wx - 1.6 * sc).toFixed(1)} ${(wy + 1.2 * sc).toFixed(1)}, ${(wx - 2.6 * sc).toFixed(1)} ${(wy + 7.4 * sc).toFixed(1)} Z`
        );
      });

      for (const em of embers) {
        const p = (s * em.speed + em.phase) % 1;
        const easeOut = 1 - Math.pow(1 - p, 2);
        const x =
          em.x0 +
          Math.sin(p * Math.PI * 2.2 + em.phase * 8) * (em.kind === "mote" ? 4.8 : 3.2) +
          em.dx * p;
        const y = em.y0 - em.rise * easeOut;
        const bell = p < 0.2 ? p / 0.2 : 1 - (p - 0.2) / 0.8;
        const maxOp = em.kind === "mote" ? 0.36 : em.kind === "slash" ? 0.88 : 0.78;
        em.node.setAttribute("cx", x.toFixed(2));
        em.node.setAttribute("cy", y.toFixed(2));
        em.node.setAttribute("r", Math.max(0.28, em.r * (0.62 + (1 - p) * 0.48)).toFixed(2));
        em.node.setAttribute("opacity", Math.max(0, bell * maxOp).toFixed(3));
      }

      floorAura.setAttribute("rx", (31 + brC * 2.0).toFixed(2));
      floorAura.setAttribute("opacity", (0.7 + brC * 0.16).toFixed(3));
      floorShadow.setAttribute("rx", (26 - brC * 1.2).toFixed(2));
    };

    const tick = (now: number) => {
      if (lastTs === null) lastTs = now;
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      virtualTime += dt * speed;
      renderFrame(virtualTime);
      rafId = window.requestAnimationFrame(tick);
    };

    renderFrame(0);
    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      applyStyleRef.current = null;
    };
  }, [uid, speed]);

  React.useEffect(() => {
    const surface: "dark" | "light" =
      resolvedTheme === "light"
        ? "light"
        : resolvedTheme === "dark"
          ? "dark"
          : typeof document !== "undefined" && !document.documentElement.classList.contains("dark")
            ? "light"
            : "dark";
    applyStyleRef.current?.(surface);
  }, [resolvedTheme]);

  const height = Math.round((size * 126) / 120);

  return (
    <svg
      ref={svgRef}
      width={size}
      height={height}
      viewBox="0 0 120 126"
      aria-hidden="true"
      className={cn("block overflow-visible select-none", className)}
    />
  );
}

export interface BitterLoadingScreenProps {
  /** Controlled progress 0..100; omit for indeterminate wise-moose-53 animation (e.g. SSR loading.tsx). */
  progress?: number;
  /** Subtitle text under "Opening Bitter AI". */
  statusText?: string;
  /** True while smoothly dissolving out into the already-loaded workspace. */
  leaving?: boolean;
  className?: string;
}

/**
 * 02. Login-Matched Obsidian Card loading screen with:
 * - 4x-Detail Katana Obsidian Claw emblem (Smoked Obsidian)
 * - Uiverse SteveBloX/wise-moose-53 rounded pill progress loader
 */
export function BitterLoadingScreen({
  progress,
  statusText = "Connecting local workspace",
  leaving = false,
  className,
}: BitterLoadingScreenProps) {
  const isControlled = typeof progress === "number";
  const clamped = isControlled ? Math.max(2, Math.min(100, progress)) : 0;

  return (
    <div
      role="status"
      aria-busy={!leaving}
      aria-label="Loading Bitter AI workspace"
      data-tauri-drag-region="deep"
      className={cn(
        "fixed inset-0 z-[1200] flex items-center justify-center bg-background p-6 text-foreground select-none transition-[opacity,transform] duration-[380ms] ease-[cubic-bezier(0.22,1,0.36,1)]",
        leaving && "pointer-events-none scale-[0.985] opacity-0",
        className
      )}
    >
      <span className="sr-only">Loading Bitter AI workspace</span>

      {/* 02. Login-Matched Obsidian Card */}
      <div
        data-tauri-drag-region="deep"
        className="flex w-[292px] max-w-full flex-col items-center rounded-2xl border border-border bg-card px-7 py-8 shadow-sm"
      >
        <KatanaObsidianEmblem size={90} speed={0.9} />

        <div className="mt-3 text-[14.5px] font-semibold tracking-[-0.015em] text-foreground">
          Opening Bitter AI
        </div>
        <div className="mt-1 text-[11.5px] text-muted-foreground">{statusText}</div>

        {/* Loading Box — Ref: Uiverse.io SteveBloX/wise-moose-53 */}
        <div
          aria-hidden="true"
          className="mt-5 h-[10px] w-[164px] overflow-hidden rounded-[7px] bg-black/[0.12] dark:bg-[rgba(236,236,238,0.253)]"
        >
          {isControlled ? (
            <div
              className="h-[10px] rounded-[7px] bg-foreground transition-[width] duration-300 ease-[cubic-bezier(0.4,1.01,1,1)] dark:bg-white"
              style={{ width: `${clamped}%` }}
            />
          ) : (
            <div className="bitter-wise-moose-bar h-[10px] rounded-[7px] bg-foreground dark:bg-white" />
          )}
        </div>
      </div>
    </div>
  );
}
