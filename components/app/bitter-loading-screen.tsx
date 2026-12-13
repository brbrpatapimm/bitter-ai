"use client";

import * as React from "react";
import { useTheme } from "next-themes";
import { cn } from "@/lib/utils";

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

// Deterministic initial SSR Frame-0 geometry so the emblem is 100% visible immediately on SSR paint (zero blank flash!)
const INIT_MAIN_D =
  "M 54.5 106.5 C 31.0 105.0, 26.5 82.0, 36.5 62.5 C 44.3 45.0, 57.9 37.5, 73.7 20.8 C 69.6 41.5, 83.7 57.5, 84.2 78.5 C 83.6 96.0, 72.5 106.8, 54.5 106.5 Z";
const INIT_LEFT_D =
  "M 43.0 104.5 C 25.5 101.0, 22.0 80.5, 27.1 63.0 C 29.3 54.0, 29.1 47.5, 33.1 43.6 C 40.7 53.5, 47.5 67.5, 52.0 84.5 C 54.5 95.5, 50.8 104.5, 43.0 104.5 Z";
const INIT_RIGHT_D =
  "M 66.5 105.2 C 84.5 103.5, 92.5 87.5, 92.0 70.5 C 91.8 60.5, 94.8 52.5, 97.6 45.5 C 83.2 56.5, 76.0 69.5, 71.5 84.5 C 68.5 94.5, 60.5 105.5, 66.5 105.2 Z";
const INIT_SUB_L =
  "M 42 74 C 34 62, 35.7 46, 44.2 35.8 C 46.4 46, 48 60, 49 74 Z";
const INIT_SUB_R =
  "M 76 76 C 84 64, 88.2 49, 88.4 35.9 C 81.0 48, 76 62, 74 76 Z";
const INIT_CENTER_CORE =
  "M 56.5 101.5 C 43.5 97.5, 43.0 79.5, 50.5 63.0 C 57.4 50.5, 63.8 44.5, 69.0 35.6 C 68.5 53.5, 74.5 70.5, 71.5 86.5 C 69.5 96.5, 63.0 102.2, 56.5 101.5 Z";
const INIT_LEFT_CORE =
  "M 43.5 99.5 C 34.5 96.5, 33.5 82.0, 36.5 69.5 C 37.3 62.0, 37.2 58.0, 38.0 55.8 C 42.5 63.0, 46.5 74.5, 48.0 87.5 C 49.0 95.0, 47.0 99.8, 43.5 99.5 Z";
const INIT_RIGHT_CORE =
  "M 69.5 99.8 C 79.5 97.5, 83.5 85.0, 83.2 73.0 C 84.1 66.0, 85.5 61.0, 87.2 57.3 C 78.5 65.5, 74.0 75.5, 71.5 87.0 C 69.8 94.5, 65.5 100.2, 69.5 99.8 Z";
const INIT_SPINE_1 =
  "M 58.0 94.5 C 52.5 81.5, 54.5 66.5, 62.3 52.0 C 64.8 44.5, 68.1 38.5, 71.3 28.6";
const INIT_SPINE_2 =
  "M 64.5 92.0 C 66.5 79.0, 67.3 66.0, 70.3 52.0 C 72.3 44.5, 72.5 39.0, 73.3 31.6";
const INIT_RIM =
  "M 69.6 41.5 C 80.5 52.5, 83.8 64.5, 84.2 78.5";
const INIT_VEIL_A =
  "M 58 92 C 45 76, 48.0 51, 64.0 19.4 C 72.5 39, 82 64, 74 90 Z";
const INIT_VEIL_B =
  "M 54 94 C 38 78, 41.0 56, 53.0 22.0 C 61.0 46, 62 68, 60 92 Z";

export interface KatanaObsidianEmblemProps {
  size?: number;
  speed?: number;
  className?: string;
}

/**
 * 4x-Detail Katana Obsidian Claw Emblem (~28 coordinated micro-layers).
 * Renders complete Frame-0 SVG directly in JSX (zero SSR blank flash!) and animates at 60fps via rAF.
 */
export function KatanaObsidianEmblem({
  size = 90,
  speed = 0.9,
  className,
}: KatanaObsidianEmblemProps) {
  const svgRef = React.useRef<SVGSVGElement | null>(null);
  const rawId = React.useId();
  const uid = React.useMemo(() => `koc-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`, [rawId]);
  const { resolvedTheme } = useTheme();

  // Default to dark on SSR (Bitter AI defaultTheme="dark"), then sync seamlessly with active theme
  const isLight = resolvedTheme === "light";
  const surfaceRef = React.useRef<"dark" | "light">(isLight ? "light" : "dark");

  React.useEffect(() => {
    surfaceRef.current = isLight ? "light" : "dark";
  }, [isLight]);

  React.useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;

    const q = <T extends Element>(sel: string) => svg.querySelector<T>(sel);

    const floorShadow = q<SVGEllipseElement>('[data-k="floor-shadow"]');
    const floorAura = q<SVGEllipseElement>('[data-k="floor-aura"]');
    const veilA = q<SVGPathElement>('[data-k="veil-a"]');
    const veilB = q<SVGPathElement>('[data-k="veil-b"]');
    const subLickL = q<SVGPathElement>('[data-k="sub-l"]');
    const subLickR = q<SVGPathElement>('[data-k="sub-r"]');
    const rightTail = q<SVGPathElement>('[data-k="right-tail"]');
    const mainPlume = q<SVGPathElement>('[data-k="main-plume"]');
    const plumeClipPath = q<SVGPathElement>('[data-k="plume-clip"]');
    const leftScythe = q<SVGPathElement>('[data-k="left-scythe"]');
    const rightCore = q<SVGPathElement>('[data-k="right-core"]');
    const centerCore = q<SVGPathElement>('[data-k="center-core"]');
    const leftCore = q<SVGPathElement>('[data-k="left-core"]');
    const convRibbon1 = q<SVGPathElement>('[data-k="conv-1"]');
    const convRibbon2 = q<SVGPathElement>('[data-k="conv-2"]');
    const spinePrimary = q<SVGPathElement>('[data-k="spine-1"]');
    const spineSecondary = q<SVGPathElement>('[data-k="spine-2"]');
    const rimSpecular = q<SVGPathElement>('[data-k="rim-spec"]');
    const maskCuts = q<SVGGElement>('[data-k="mask-cuts"]');
    const clawGroup = q<SVGGElement>('[data-k="claw-group"]');
    const gapAura1 = q<SVGPathElement>('[data-k="gap-1"]');
    const gapAura2 = q<SVGPathElement>('[data-k="gap-2"]');
    const upperSheen = q<SVGPathElement>('[data-k="sheen-1"]');
    const lowerSheen = q<SVGPathElement>('[data-k="sheen-2"]');
    const tipSpark1 = q<SVGCircleElement>('[data-k="tip-1"]');
    const tipSpark2 = q<SVGCircleElement>('[data-k="tip-2"]');
    const gFang = q<SVGLinearGradientElement>('[data-k="g-fang"]');
    const gSheen1 = q<SVGLinearGradientElement>('[data-k="g-sheen-1"]');
    const gSheen2 = q<SVGLinearGradientElement>('[data-k="g-sheen-2"]');
    const wisps = Array.from(svg.querySelectorAll<SVGPathElement>('[data-k="wisp"]'));
    const emberNodes = Array.from(svg.querySelectorAll<SVGCircleElement>('[data-k="ember"]'));

    const h3 = (t: number, ph: number) =>
      Math.sin(t + ph) * 0.56 +
      Math.sin(t * 1.72 + ph * 1.3) * 0.3 +
      Math.sin(t * 2.68 - ph * 0.7) * 0.14;

    const updateSheen = (
      grad: SVGLinearGradientElement | null,
      pathNode: SVGPathElement | null,
      globalT: number,
      offsetSec: number,
      mult: number
    ) => {
      if (!grad || !pathNode) return;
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
        "M 54.5 106.5",
        `C 31.0 105.0, 26.5 82.0, ${(36.5 + wBase * 1.8).toFixed(1)} 62.5`,
        `C ${(45.5 + wMid * 3.0).toFixed(1)} 45.0, ${(59.5 + wMid * 3.8).toFixed(1)} 37.5, ${tipX.toFixed(1)} ${tipY.toFixed(1)}`,
        `C ${(72.2 + wTip * 3.0).toFixed(1)} 41.5, ${(84.8 + wMid * 2.8).toFixed(1)} 57.5, ${(84.2 + wBase * 1.5).toFixed(1)} 78.5`,
        "C 83.6 96.0, 72.5 106.8, 54.5 106.5 Z",
      ].join(" ");
      mainPlume?.setAttribute("d", mainD);
      plumeClipPath?.setAttribute("d", mainD);

      const lTipX = 30.8 + tL * 3.8;
      const lTipY = 41.0 + brL * 3.6;
      leftScythe?.setAttribute(
        "d",
        [
          "M 43.0 104.5",
          `C 25.5 101.0, 22.0 80.5, ${(25.8 + wL * 1.7).toFixed(1)} 63.0`,
          `C ${(27.5 + wL * 2.4).toFixed(1)} 54.0, ${(27.5 + tL * 2.6).toFixed(1)} 47.5, ${lTipX.toFixed(1)} ${lTipY.toFixed(1)}`,
          `C ${(39.0 + wL * 2.2).toFixed(1)} 53.5, 47.5 67.5, 52.0 84.5`,
          "C 54.5 95.5, 50.8 104.5, 43.0 104.5 Z",
        ].join(" ")
      );

      const rTipX = 95.8 + tR * 3.8;
      const rTipY = 45.0 + brR * 3.6;
      rightTail?.setAttribute(
        "d",
        [
          "M 66.5 105.2",
          `C 84.5 103.5, 92.5 87.5, ${(92.0 + wR * 1.9).toFixed(1)} 70.5`,
          `C ${(91.8 + wR * 2.4).toFixed(1)} 60.5, ${(93.5 + tR * 2.6).toFixed(1)} 52.5, ${rTipX.toFixed(1)} ${rTipY.toFixed(1)}`,
          `C ${(83.2 + wR * 2.0).toFixed(1)} 56.5, 76.0 69.5, 71.5 84.5`,
          "C 68.5 94.5, 60.5 105.5, 66.5 105.2 Z",
        ].join(" ")
      );

      const sL = Math.sin(s * 1.48 + 0.8);
      const sR = Math.sin(s * 1.42 + 2.6);
      subLickL?.setAttribute(
        "d",
        `M 42 74 C 34 62, ${(34 + sL * 2.4).toFixed(1)} 46, ${(41.5 + sL * 3.8).toFixed(1)} ${(33.5 + brL * 3.2).toFixed(1)} C ${(45 + sL * 2.0).toFixed(1)} 46, 48 60, 49 74 Z`
      );
      subLickR?.setAttribute(
        "d",
        `M 76 76 C 84 64, ${(87 + sR * 2.4).toFixed(1)} 49, ${(86.5 + sR * 3.6).toFixed(1)} ${(35.5 + brR * 3.4).toFixed(1)} C ${(80 + sR * 2.0).toFixed(1)} 48, 76 62, 74 76 Z`
      );

      centerCore?.setAttribute(
        "d",
        [
          "M 56.5 101.5",
          `C 43.5 97.5, 43.0 79.5, ${(51.5 + wMid * 2.4).toFixed(1)} 63.0`,
          `C ${(58.5 + wMid * 2.8).toFixed(1)} 50.5, ${(66.5 + wTip * 3.2).toFixed(1)} 44.5, ${(72.2 + wTip * 3.8).toFixed(1)} ${(35.0 + brC * 3.2).toFixed(1)}`,
          `C ${(69.5 + wMid * 2.4).toFixed(1)} 53.5, ${(74.5 + wBase * 1.7).toFixed(1)} 70.5, 71.5 86.5`,
          "C 69.5 96.5, 63.0 102.2, 56.5 101.5 Z",
        ].join(" ")
      );

      leftCore?.setAttribute(
        "d",
        [
          "M 43.5 99.5",
          `C 34.5 96.5, 33.5 82.0, ${(35.2 + wL * 1.7).toFixed(1)} 69.5`,
          `C ${(36.2 + tL * 1.9).toFixed(1)} 62.0, ${(36.0 + tL * 2.1).toFixed(1)} 58.0, ${(36.5 + tL * 2.5).toFixed(1)} ${(54.0 + brL * 2.5).toFixed(1)}`,
          "C 42.5 63.0, 46.5 74.5, 48.0 87.5",
          "C 49.0 95.0, 47.0 99.8, 43.5 99.5 Z",
        ].join(" ")
      );

      rightCore?.setAttribute(
        "d",
        [
          "M 69.5 99.8",
          `C 79.5 97.5, 83.5 85.0, ${(83.2 + wR * 1.7).toFixed(1)} 73.0`,
          `C ${(83.2 + tR * 1.9).toFixed(1)} 66.0, ${(84.5 + tR * 2.1).toFixed(1)} 61.0, ${(86.0 + tR * 2.5).toFixed(1)} ${(57.0 + brR * 2.5).toFixed(1)}`,
          "C 78.5 65.5, 74.0 75.5, 71.5 87.0",
          "C 69.8 94.5, 65.5 100.2, 69.5 99.8 Z",
        ].join(" ")
      );

      const cv1 = (s * 0.28) % 1;
      const cvY1 = 100 - cv1 * 68;
      convRibbon1?.setAttribute("opacity", (Math.sin(cv1 * Math.PI) * 0.72).toFixed(3));
      convRibbon1?.setAttribute(
        "d",
        `M ${(48 + cv1 * 12).toFixed(1)} ${(cvY1 + 16).toFixed(1)} Q ${(58 + wMid * 3 + cv1 * 8).toFixed(1)} ${(cvY1 + 4).toFixed(1)}, ${(55 + wTip * 3.5 + cv1 * 18).toFixed(1)} ${(cvY1 - 12).toFixed(1)}`
      );

      const cv2 = (s * 0.28 + 0.5) % 1;
      const cvY2 = 102 - cv2 * 66;
      convRibbon2?.setAttribute("opacity", (Math.sin(cv2 * Math.PI) * 0.62).toFixed(3));
      convRibbon2?.setAttribute(
        "d",
        `M ${(64 + cv2 * 6).toFixed(1)} ${(cvY2 + 15).toFixed(1)} Q ${(58 - wMid * 2.5 + cv2 * 10).toFixed(1)} ${(cvY2 + 2).toFixed(1)}, ${(64 + wTip * 3 + cv2 * 12).toFixed(1)} ${(cvY2 - 12).toFixed(1)}`
      );

      spinePrimary?.setAttribute(
        "d",
        `M 58.0 94.5 C 52.5 81.5, ${(55.5 + wMid * 2.4).toFixed(1)} 66.5, ${(63.5 + wMid * 3.0).toFixed(1)} 52.0 C ${(67.5 + wTip * 3.2).toFixed(1)} 44.5, ${(71.5 + wTip * 4.0).toFixed(1)} 38.5, ${(75.0 + wTip * 4.4).toFixed(1)} ${(28.0 + brC * 3.4).toFixed(1)}`
      );
      spineSecondary?.setAttribute(
        "d",
        `M 64.5 92.0 C 66.5 79.0, ${(68.0 + wMid * 1.8).toFixed(1)} 66.0, ${(72.5 + wTip * 2.6).toFixed(1)} 52.0 C ${(74.8 + wTip * 3.0).toFixed(1)} 44.5, ${(75.5 + wTip * 3.6).toFixed(1)} 39.0, ${(76.8 + wTip * 4.2).toFixed(1)} ${(31.0 + brC * 3.0).toFixed(1)}`
      );
      spineSecondary?.setAttribute("opacity", (0.35 + (brC + 1) * 0.22).toFixed(3));

      rimSpecular?.setAttribute(
        "d",
        `M ${(72.2 + wTip * 3.0).toFixed(1)} 41.5 C ${(81.5 + wMid * 2.6).toFixed(1)} 52.5, ${(84.8 + wMid * 2.4).toFixed(1)} 64.5, ${(84.2 + wBase * 1.5).toFixed(1)} 78.5`
      );
      rimSpecular?.setAttribute("opacity", (0.32 + (wMid + 1) * 0.24).toFixed(3));

      const vA = Math.sin(s * 0.9 - 1.1) * 5.6;
      const vB = Math.sin(s * 0.82 + 1.8) * 5.2;
      veilA?.setAttribute(
        "d",
        `M 58 92 C 45 76, ${(51 + vA * 0.6).toFixed(1)} 51, ${(69 + vA).toFixed(1)} ${(15 + Math.cos(s * 0.92) * 4.4).toFixed(1)} C ${(76 + vA * 0.7).toFixed(1)} 39, 82 64, 74 90 Z`
      );
      veilB?.setAttribute(
        "d",
        `M 54 94 C 38 78, ${(38 + vB * 0.6).toFixed(1)} 56, ${(48 + vB).toFixed(1)} ${(22 + Math.sin(s * 0.86) * 4.0).toFixed(1)} C ${(56 + vB * 0.6).toFixed(1)} 46, 62 68, 60 92 Z`
      );

      const cDx = wL * 0.42;
      const cDy = brC * 0.52;
      const xf = `translate(${cDx.toFixed(2)}, ${cDy.toFixed(2)})`;
      maskCuts?.setAttribute("transform", xf);
      clawGroup?.setAttribute("transform", xf);

      gFang?.setAttribute("x2", (0.95 + wMid * 0.14).toFixed(2));
      gFang?.setAttribute("y2", (0.05 + brC * 0.12).toFixed(2));
      gapAura1?.setAttribute("opacity", (0.45 + (brC + 1) * 0.28).toFixed(3));
      gapAura2?.setAttribute("opacity", (0.38 + (brL + 1) * 0.24).toFixed(3));

      updateSheen(gSheen1, upperSheen, globalT, 0, 1.0);
      updateSheen(gSheen2, lowerSheen, globalT, 4.12, 0.85);

      const sp1 = Math.pow((Math.sin(s * 2.1 + 0.4) + 1) * 0.5, 2.2);
      const sp2 = Math.pow((Math.sin(s * 1.9 + 2.3) + 1) * 0.5, 2.2);
      tipSpark1?.setAttribute("opacity", (0.18 + sp1 * 0.72).toFixed(3));
      tipSpark1?.setAttribute("r", (0.9 + sp1 * 0.75).toFixed(2));
      tipSpark2?.setAttribute("opacity", (0.15 + sp2 * 0.65).toFixed(3));
      tipSpark2?.setAttribute("r", (0.8 + sp2 * 0.65).toFixed(2));

      WISP_CONFIGS.forEach((wc, idx) => {
        const wNode = wisps[idx];
        if (!wNode) return;
        const wp = (s * wc.speed + wc.phase) % 1;
        const wa = Math.sin(wp * Math.PI) * wc.maxA;
        const wx = wc.x0 + Math.sin(wp * Math.PI * 2 + wc.phase * 6) * wc.amp + wp * wc.dx;
        const wy = wc.y0 - wp * wc.dy;
        const sc = wc.scale * (0.75 + (1 - wp) * 0.4);
        wNode.setAttribute("opacity", wa.toFixed(3));
        wNode.setAttribute(
          "d",
          `M ${(wx - 2.6 * sc).toFixed(1)} ${(wy + 7.4 * sc).toFixed(1)} Q ${(wx + 3.8 * sc).toFixed(1)} ${(wy + 1.4 * sc).toFixed(1)}, ${(wx + 1.4 * sc).toFixed(1)} ${(wy - 6.0 * sc).toFixed(1)} Q ${(wx - 1.6 * sc).toFixed(1)} ${(wy + 1.2 * sc).toFixed(1)}, ${(wx - 2.6 * sc).toFixed(1)} ${(wy + 7.4 * sc).toFixed(1)} Z`
        );
      });

      EMBER_SPECS.forEach((em, idx) => {
        const node = emberNodes[idx];
        if (!node) return;
        const p = (s * em.speed + em.phase) % 1;
        const easeOut = 1 - Math.pow(1 - p, 2);
        const x =
          em.x0 +
          Math.sin(p * Math.PI * 2.2 + em.phase * 8) * (em.kind === "mote" ? 4.8 : 3.2) +
          em.dx * p;
        const y = em.y0 - em.rise * easeOut;
        const bell = p < 0.2 ? p / 0.2 : 1 - (p - 0.2) / 0.8;
        const maxOp = em.kind === "mote" ? 0.36 : em.kind === "slash" ? 0.88 : 0.78;
        node.setAttribute("cx", x.toFixed(2));
        node.setAttribute("cy", y.toFixed(2));
        node.setAttribute("r", Math.max(0.28, em.r * (0.62 + (1 - p) * 0.48)).toFixed(2));
        node.setAttribute("opacity", Math.max(0, bell * maxOp).toFixed(3));
      });

      floorAura?.setAttribute("rx", (31 + brC * 2.0).toFixed(2));
      floorAura?.setAttribute("opacity", (0.7 + brC * 0.16).toFixed(3));
      floorShadow?.setAttribute("rx", (26 - brC * 1.2).toFixed(2));
    };

    const tick = (now: number) => {
      if (lastTs === null) lastTs = now;
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      virtualTime += dt * speed;
      renderFrame(virtualTime);
      rafId = window.requestAnimationFrame(tick);
    };

    renderFrame(0.02);
    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [uid, speed]);

  const height = Math.round((size * 126) / 120);
  const strokeFlame = isLight ? "rgba(9,9,11,0.18)" : "rgba(244,244,248,0.26)";
  const strokeFlameWidth = isLight ? 0.8 : 0.86;

  return (
    <svg
      ref={svgRef}
      width={size}
      height={height}
      viewBox="0 0 120 126"
      aria-hidden="true"
      className={cn("block overflow-visible select-none", className)}
    >
      <defs>
        <filter id={`bl-${uid}`} x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="1.75" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
        <filter id={`fl-${uid}`} x="-45%" y="-45%" width="190%" height="190%">
          <feGaussianBlur stdDeviation="7.5" />
        </filter>
        <filter id={`vl-${uid}`} x="-35%" y="-35%" width="170%" height="170%">
          <feGaussianBlur stdDeviation="1.6" />
        </filter>
        <filter id={`pn-${uid}`} x="-80%" y="-80%" width="260%" height="260%">
          <feGaussianBlur stdDeviation="1.3" result="pb" />
          <feMerge>
            <feMergeNode in="pb" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>

        {/* Smoked Obsidian Gradients (SSR-safe Dark & Light) */}
        <linearGradient id={`gm-${uid}`} x1="0.20" y1="1" x2="0.86" y2="0">
          {isLight ? (
            <>
              <stop offset="0%" stopColor="#070709" stopOpacity="1" />
              <stop offset="48%" stopColor="#232329" stopOpacity="0.97" />
              <stop offset="84%" stopColor="#52525c" stopOpacity="0.90" />
              <stop offset="100%" stopColor="#787885" stopOpacity="0.72" />
            </>
          ) : (
            <>
              <stop offset="0%" stopColor="#070709" stopOpacity="1" />
              <stop offset="38%" stopColor="#202026" stopOpacity="0.98" />
              <stop offset="74%" stopColor="#686875" stopOpacity="0.94" />
              <stop offset="94%" stopColor="#d8d8e2" stopOpacity="0.88" />
              <stop offset="100%" stopColor="#f4f4f8" stopOpacity="0.82" />
            </>
          )}
        </linearGradient>

        <linearGradient id={`gs-${uid}`} x1="0.28" y1="1" x2="0.72" y2="0">
          {isLight ? (
            <>
              <stop offset="0%" stopColor="#0c0c0f" stopOpacity="0.97" />
              <stop offset="58%" stopColor="#303038" stopOpacity="0.91" />
              <stop offset="100%" stopColor="#686874" stopOpacity="0.62" />
            </>
          ) : (
            <>
              <stop offset="0%" stopColor="#0c0c0f" stopOpacity="0.97" />
              <stop offset="48%" stopColor="#2f2f37" stopOpacity="0.93" />
              <stop offset="84%" stopColor="#7c7c89" stopOpacity="0.84" />
              <stop offset="100%" stopColor="#d0d0da" stopOpacity="0.68" />
            </>
          )}
        </linearGradient>

        <linearGradient id={`gsub-${uid}`} x1="0.35" y1="1" x2="0.68" y2="0">
          {isLight ? (
            <>
              <stop offset="0%" stopColor="#141418" stopOpacity="0.82" />
              <stop offset="65%" stopColor="#484852" stopOpacity="0.68" />
              <stop offset="100%" stopColor="#71717a" stopOpacity="0.45" />
            </>
          ) : (
            <>
              <stop offset="0%" stopColor="#121216" stopOpacity="0.85" />
              <stop offset="60%" stopColor="#4a4a55" stopOpacity="0.72" />
              <stop offset="100%" stopColor="#d4d4de" stopOpacity="0.52" />
            </>
          )}
        </linearGradient>

        <linearGradient id={`gc-${uid}`} x1="0.25" y1="1" x2="0.75" y2="0">
          {isLight ? (
            <>
              <stop offset="0%" stopColor="#000000" stopOpacity="0.80" />
              <stop offset="62%" stopColor="#3f3f46" stopOpacity="0.34" />
              <stop offset="100%" stopColor="#a1a1aa" stopOpacity="0" />
            </>
          ) : (
            <>
              <stop offset="0%" stopColor="#030304" stopOpacity="0.88" />
              <stop offset="46%" stopColor="#4c4c56" stopOpacity="0.44" />
              <stop offset="84%" stopColor="#ececf2" stopOpacity="0.36" />
              <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
            </>
          )}
        </linearGradient>

        <linearGradient id={`gcv-${uid}`} x1="0.2" y1="1" x2="0.8" y2="0">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0" />
          <stop offset="42%" stopColor={isLight ? "#a1a1aa" : "#d4d4de"} stopOpacity="0.26" />
          <stop offset="82%" stopColor="#ffffff" stopOpacity={isLight ? "0.1" : "0.18"} />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </linearGradient>

        <linearGradient id={`gsp-${uid}`} x1="0.2" y1="1" x2="0.8" y2="0">
          <stop offset="0%" stopColor={isLight ? "#27272a" : "#71717a"} stopOpacity="0" />
          <stop offset="46%" stopColor={isLight ? "#52525b" : "#d4d4dc"} stopOpacity={isLight ? "0.32" : "0.44"} />
          <stop offset="100%" stopColor={isLight ? "#d4d4d8" : "#ffffff"} stopOpacity={isLight ? "0.58" : "0.82"} />
        </linearGradient>

        <linearGradient id={`gva-${uid}`} x1="0.3" y1="1" x2="0.7" y2="0">
          <stop offset="0%" stopColor={isLight ? "#27272a" : "#3f3f46"} stopOpacity="0.24" />
          <stop offset="60%" stopColor={isLight ? "#52525b" : "#a1a1aa"} stopOpacity={isLight ? "0.12" : "0.24"} />
          <stop offset="100%" stopColor={isLight ? "#71717a" : "#ffffff"} stopOpacity="0" />
        </linearGradient>

        <linearGradient id={`gvb-${uid}`} x1="0.6" y1="1" x2="0.3" y2="0">
          <stop offset="0%" stopColor={isLight ? "#3f3f46" : "#27272a"} stopOpacity="0.20" />
          <stop offset="65%" stopColor={isLight ? "#52525b" : "#9494a0"} stopOpacity={isLight ? "0.10" : "0.20"} />
          <stop offset="100%" stopColor={isLight ? "#71717a" : "#ffffff"} stopOpacity="0" />
        </linearGradient>

        <linearGradient data-k="g-fang" id={`gf-${uid}`} x1="0" y1="1" x2="1" y2="0">
          {isLight ? (
            <>
              <stop offset="0%" stopColor="#050506" stopOpacity="0.98" />
              <stop offset="46%" stopColor="#27272d" stopOpacity="0.90" />
              <stop offset="82%" stopColor="#52525b" stopOpacity="0.54" />
              <stop offset="100%" stopColor="#18181b" stopOpacity="0" />
            </>
          ) : (
            <>
              <stop offset="0%" stopColor="#ffffff" stopOpacity="0.98" />
              <stop offset="36%" stopColor="#d4d4de" stopOpacity="0.92" />
              <stop offset="72%" stopColor="#52525c" stopOpacity="0.68" />
              <stop offset="100%" stopColor="#18181b" stopOpacity="0" />
            </>
          )}
        </linearGradient>

        <linearGradient data-k="g-sheen-1" id={`gsh1-${uid}`} gradientUnits="userSpaceOnUse" x1="0" y1="105" x2="70" y2="60">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0" />
          <stop offset="42%" stopColor="#ffffff" stopOpacity="0" />
          <stop offset="50%" stopColor="#ffffff" stopOpacity="0.96" />
          <stop offset="58%" stopColor="#ffffff" stopOpacity="0" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </linearGradient>

        <linearGradient data-k="g-sheen-2" id={`gsh2-${uid}`} gradientUnits="userSpaceOnUse" x1="0" y1="115" x2="70" y2="72">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0" />
          <stop offset="42%" stopColor="#ffffff" stopOpacity="0" />
          <stop offset="50%" stopColor="#ffffff" stopOpacity="0.96" />
          <stop offset="58%" stopColor="#ffffff" stopOpacity="0" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </linearGradient>

        {/* Authentic Bitter AI Twin 37° Claw Mask */}
        <mask id={`mk-${uid}`}>
          <rect x="-45" y="-45" width="210" height="220" fill="white" />
          <g data-k="mask-cuts">
            <path d="M 11.4 95.8 L 63.8 60.8 L 19.6 102.0 Z" fill="black" />
            <path d="M 14.8 108.0 L 67.4 73.4 L 23.0 114.2 Z" fill="black" />
          </g>
        </mask>

        <clipPath id={`pc-${uid}`}>
          <path data-k="plume-clip" d={INIT_MAIN_D} />
        </clipPath>
      </defs>

      {/* Floor hearth shadow + thermal halo */}
      <ellipse
        data-k="floor-shadow"
        cx="58"
        cy="107.5"
        rx="26"
        ry="5.5"
        fill={isLight ? "rgba(0,0,0,0.18)" : "rgba(0,0,0,0.55)"}
        filter={`url(#fl-${uid})`}
      />
      <ellipse
        data-k="floor-aura"
        cx="58"
        cy="103.5"
        rx="31"
        ry="10.5"
        fill={isLight ? "rgba(24,24,27,0.13)" : "rgba(218,218,226,0.16)"}
        opacity="0.74"
        filter={`url(#fl-${uid})`}
      />

      {/* Masked Living Flame Assembly */}
      <g mask={`url(#mk-${uid})`}>
        <path data-k="veil-a" d={INIT_VEIL_A} fill={`url(#gva-${uid})`} filter={`url(#vl-${uid})`} />
        <path data-k="veil-b" d={INIT_VEIL_B} fill={`url(#gvb-${uid})`} filter={`url(#vl-${uid})`} />

        <g filter={`url(#bl-${uid})`}>
          <path data-k="sub-l" d={INIT_SUB_L} fill={`url(#gsub-${uid})`} />
          <path data-k="sub-r" d={INIT_SUB_R} fill={`url(#gsub-${uid})`} />
          <path data-k="right-tail" d={INIT_RIGHT_D} fill={`url(#gs-${uid})`} stroke={strokeFlame} strokeWidth={strokeFlameWidth} />
          <path data-k="main-plume" d={INIT_MAIN_D} fill={`url(#gm-${uid})`} stroke={strokeFlame} strokeWidth={strokeFlameWidth} />
          <path data-k="left-scythe" d={INIT_LEFT_D} fill={`url(#gs-${uid})`} stroke={strokeFlame} strokeWidth={strokeFlameWidth} />

          <path data-k="right-core" d={INIT_RIGHT_CORE} fill={`url(#gc-${uid})`} />
          <path data-k="center-core" d={INIT_CENTER_CORE} fill={`url(#gc-${uid})`} />
          <path data-k="left-core" d={INIT_LEFT_CORE} fill={`url(#gc-${uid})`} />

          <g clipPath={`url(#pc-${uid})`}>
            <path data-k="conv-1" d="M 52 96 Q 60 80, 62 66" fill="none" stroke={`url(#gcv-${uid})`} strokeWidth="2.2" strokeLinecap="round" opacity="0.4" />
            <path data-k="conv-2" d="M 66 94 Q 62 78, 68 64" fill="none" stroke={`url(#gcv-${uid})`} strokeWidth="1.4" strokeLinecap="round" opacity="0.3" />
          </g>

          <path data-k="spine-1" d={INIT_SPINE_1} fill="none" stroke={`url(#gsp-${uid})`} strokeWidth={isLight ? 1.05 : 1.1} strokeLinecap="round" />
          <path data-k="spine-2" d={INIT_SPINE_2} fill="none" stroke={`url(#gsp-${uid})`} strokeWidth={isLight ? 0.65 : 0.72} strokeLinecap="round" opacity="0.55" />
          <path data-k="rim-spec" d={INIT_RIM} fill="none" stroke={isLight ? "rgba(255,255,255,0.45)" : "rgba(244,244,250,0.48)"} strokeWidth={isLight ? 0.9 : 1.05} strokeLinecap="round" opacity="0.48" />
        </g>
      </g>

      {/* Sculpted 3D Bitter Claw Overlay */}
      <g data-k="claw-group">
        <path data-k="gap-1" d="M 25.0 95.0 L 62.0 61.8" fill="none" stroke={isLight ? "rgba(255,255,255,0.32)" : "rgba(244,244,250,0.22)"} strokeWidth="2.1" strokeLinecap="round" opacity="0.6" filter={`url(#pn-${uid})`} />
        <path data-k="gap-2" d="M 28.4 107.0 L 65.6 74.4" fill="none" stroke={isLight ? "rgba(255,255,255,0.26)" : "rgba(244,244,250,0.18)"} strokeWidth="1.9" strokeLinecap="round" opacity="0.52" filter={`url(#pn-${uid})`} />
        <path d="M 26.0 96.4 L 62.6 62.0" fill="none" stroke={isLight ? "rgba(0,0,0,0.45)" : "rgba(0,0,0,0.70)"} strokeWidth="1.25" strokeLinecap="round" />
        <path d="M 29.4 108.4 L 66.2 74.6" fill="none" stroke={isLight ? "rgba(0,0,0,0.40)" : "rgba(0,0,0,0.64)"} strokeWidth="1.15" strokeLinecap="round" />
        <path d="M 10.2 95.0 L 35.2 75.4 L 32.6 81.2 Z" fill={`url(#gf-${uid})`} />
        <path d="M 13.6 107.2 L 39.0 87.4 L 36.4 93.2 Z" fill={`url(#gf-${uid})`} />
        <path d="M 11.0 94.5 L 62.4 61.6" fill="none" stroke={isLight ? "rgba(255,255,255,0.72)" : "rgba(244,244,248,0.64)"} strokeWidth={isLight ? 0.95 : 0.92} strokeLinecap="round" />
        <path d="M 14.4 106.7 L 66.0 74.2" fill="none" stroke={isLight ? "rgba(255,255,255,0.62)" : "rgba(244,244,248,0.54)"} strokeWidth={isLight ? 0.85 : 0.84} strokeLinecap="round" />
        <path data-k="sheen-1" d="M 11.0 94.5 L 62.4 61.6" fill="none" stroke={`url(#gsh1-${uid})`} strokeWidth="1.75" strokeLinecap="round" opacity="0" />
        <path data-k="sheen-2" d="M 14.4 106.7 L 66.0 74.2" fill="none" stroke={`url(#gsh2-${uid})`} strokeWidth="1.55" strokeLinecap="round" opacity="0" />
        <circle data-k="tip-1" cx="62.6" cy="61.5" r="1.2" fill="#ffffff" opacity="0.55" filter={`url(#pn-${uid})`} />
        <circle data-k="tip-2" cx="66.1" cy="74.1" r="1.05" fill={isLight ? "#e4e4e7" : "#e4e4ec"} opacity="0.45" filter={`url(#pn-${uid})`} />
      </g>

      {/* Detached Calligraphic Ink-Smoke Wisps + 14 Layered Micro-Embers */}
      <g>
        {WISP_CONFIGS.map((_, idx) => (
          <path key={`w-${idx}`} data-k="wisp" fill={`url(#gsp-${uid})`} opacity="0" />
        ))}
        {EMBER_SPECS.map((em, idx) => (
          <circle
            key={`e-${idx}`}
            data-k="ember"
            cx={em.x0}
            cy={em.y0}
            r={em.r}
            fill={
              isLight
                ? em.kind === "mote"
                  ? "#52525b"
                  : "#18181b"
                : em.kind === "slash"
                  ? "#ffffff"
                  : em.kind === "mote"
                    ? "#a1a1aa"
                    : "#e4e4ec"
            }
            opacity="0"
          />
        ))}
      </g>
    </svg>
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
 * Compact Minimalist Horizontal Obsidian Loading Card (356×164) with:
 * - Left: 4x-Detail Katana Obsidian Claw emblem (72px, Smoked Obsidian, SSR-visible from frame 0)
 * - Right: Bitter AI + status + #3 Razor Comet Filament + % progress bar
 */
export function BitterLoadingScreen({
  progress,
  statusText = "Preparing workspace",
  leaving = false,
  className,
}: BitterLoadingScreenProps) {
  const isControlled = typeof progress === "number";
  const clamped = isControlled ? Math.max(6, Math.min(100, Math.round(progress))) : 0;

  return (
    <div
      role="status"
      aria-busy={!leaving}
      aria-label="Loading Bitter AI workspace"
      data-tauri-drag-region="deep"
      className={cn(
        "bitter-loading-motion fixed inset-0 z-[1200] flex items-center justify-center bg-background p-4 text-foreground select-none transition-[opacity,transform] duration-[320ms] ease-[cubic-bezier(0.22,1,0.36,1)]",
        leaving && "pointer-events-none scale-[0.985] opacity-0",
        className
      )}
    >
      <span className="sr-only">Loading Bitter AI workspace</span>

      {/* Compact Horizontal Obsidian Card (~356×164) */}
      <div
        data-tauri-drag-region="deep"
        className="flex h-[164px] w-[356px] max-w-full flex-row items-center gap-4 rounded-[18px] border border-border bg-card px-5 py-4 shadow-sm"
      >
        <div className="flex h-[82px] w-[78px] shrink-0 items-center justify-center">
          <KatanaObsidianEmblem size={72} speed={0.9} />
        </div>

        <div className="flex min-w-0 flex-1 flex-col justify-center pr-1">
          <div className="text-[14.5px] leading-tight font-semibold tracking-[-0.015em] text-foreground">
            Bitter AI
          </div>
          <div className="mt-0.5 truncate text-[11.5px] text-muted-foreground">{statusText}</div>

          {/* #3 Razor Comet Filament + % */}
          <div aria-hidden="true" className="mt-2.5 w-full max-w-[196px]">
            <div className="mb-1.5 flex items-center justify-end">
              <span className="font-mono text-[10px] leading-none text-muted-foreground tabular-nums">
                {isControlled ? `${clamped}%` : "…"}
              </span>
            </div>
            <div className="relative h-[3px] w-full rounded-full bg-black/[0.12] dark:bg-white/[0.12]">
              {isControlled ? (
                <div
                  className="bitter-loading-motion relative h-full rounded-full bg-gradient-to-r from-neutral-500 via-neutral-800 to-neutral-950 transition-[width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] dark:from-[#71717a] dark:via-[#d4d4d8] dark:to-white"
                  style={{ width: `${clamped}%` }}
                >
                  <span className="bitter-comet-head absolute -right-[2px] top-1/2 h-[6px] w-[6px] rounded-full bg-foreground dark:bg-white dark:shadow-[0_0_10px_rgba(255,255,255,0.95)]" />
                </div>
              ) : (
                <div className="bitter-wise-moose-bar relative h-full rounded-full bg-gradient-to-r from-neutral-500 via-neutral-800 to-neutral-950 dark:from-[#71717a] dark:via-[#d4d4d8] dark:to-white">
                  <span className="bitter-comet-head absolute -right-[2px] top-1/2 h-[6px] w-[6px] rounded-full bg-foreground dark:bg-white dark:shadow-[0_0_10px_rgba(255,255,255,0.95)]" />
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
