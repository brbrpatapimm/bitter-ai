"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

const WIN_W = 396;
const WIN_H = 200;
const PAD_X = 16;
const PAD_Y = 16;
const CARD_W = 364;
const CARD_H = 168;

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function easeOutQuart(x: number): number {
  return 1 - Math.pow(1 - clamp(x, 0, 1), 4);
}

function easeInOutCubic(x: number): number {
  const c = clamp(x, 0, 1);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

function drawStarGlint(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  alpha: number,
  rot = 0
) {
  if (alpha <= 0.01) return;
  c.save();
  c.translate(x, y);
  c.rotate(rot);
  c.globalCompositeOperation = "lighter";
  c.globalAlpha = Math.min(1, alpha);
  c.shadowColor = "rgba(244,244,246,0.92)";
  c.shadowBlur = 7;
  c.fillStyle = "#ffffff";
  const thin = Math.max(0.65, radius * 0.08);
  c.beginPath();
  c.moveTo(-radius * 1.35, 0);
  c.lineTo(-thin, -thin);
  c.lineTo(0, -radius * 0.94);
  c.lineTo(thin, -thin);
  c.lineTo(radius * 1.35, 0);
  c.lineTo(thin, thin);
  c.lineTo(0, radius * 0.94);
  c.lineTo(-thin, thin);
  c.closePath();
  c.fill();
  c.beginPath();
  c.arc(0, 0, Math.max(0.9, radius * 0.12), 0, Math.PI * 2);
  c.fill();
  c.restore();
}

function drawTaperedCurve(
  c: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  cx1: number,
  cy1: number,
  x1: number,
  y1: number,
  width: number,
  alpha: number
) {
  if (alpha <= 0.01) return;
  const steps = 14;
  const left: Array<{ x: number; y: number }> = [];
  const right: Array<{ x: number; y: number }> = [];
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const inv = 1 - f;
    const x = inv * inv * x0 + 2 * inv * f * cx1 + f * f * x1;
    const y = inv * inv * y0 + 2 * inv * f * cy1 + f * f * y1;
    const tx = 2 * inv * (cx1 - x0) + 2 * f * (x1 - cx1);
    const ty = 2 * inv * (cy1 - y0) + 2 * f * (y1 - cy1);
    const len = Math.hypot(tx, ty) || 1;
    const nx = -ty / len;
    const ny = tx / len;
    const taper = Math.sin(f * Math.PI);
    const w = width * taper * taper;
    left.push({ x: x + nx * w, y: y + ny * w });
    right.push({ x: x - nx * w, y: y - ny * w });
  }
  c.save();
  c.globalCompositeOperation = "lighter";
  const g = c.createLinearGradient(x0, y0, x1, y1);
  g.addColorStop(0, "rgba(255,255,255,0)");
  g.addColorStop(0.38, `rgba(244,244,248,${Math.min(0.95, alpha).toFixed(3)})`);
  g.addColorStop(0.68, `rgba(220,222,228,${Math.min(0.75, alpha * 0.72).toFixed(3)})`);
  g.addColorStop(1, "rgba(255,255,255,0)");
  c.fillStyle = g;
  c.beginPath();
  c.moveTo(left[0].x, left[0].y);
  for (let i = 1; i <= steps; i++) c.lineTo(left[i].x, left[i].y);
  for (let i = steps; i >= 0; i--) c.lineTo(right[i].x, right[i].y);
  c.closePath();
  c.fill();
  c.restore();
}

const AURA_SEEDS = (() => {
  const arr: Array<{ a: number; b: number; c: number; d: number; ph: number }> = [];
  let s = 7252;
  const rand = () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
  for (let i = 0; i < 14; i++) {
    arr.push({ a: rand(), b: rand(), c: rand(), d: rand(), ph: rand() * Math.PI * 2 });
  }
  return arr;
})();

const HAORI_LANES = [
  { sy: 0.24, ey: 0.31, bend: -9, w: 1.55 },
  { sy: 0.32, ey: 0.36, bend: -6, w: 1.95 },
  { sy: 0.39, ey: 0.44, bend: 5, w: 2.15 },
  { sy: 0.47, ey: 0.49, bend: 7, w: 1.45 },
  { sy: 0.62, ey: 0.68, bend: -5, w: 1.55 },
  { sy: 0.80, ey: 0.85, bend: -4, w: 1.75 },
];

function drawHaoriSlipstreamAura(
  c: CanvasRenderingContext2D,
  lx: number,
  ty: number,
  size: number,
  t: number,
  amp: number,
  layer: "back" | "front"
) {
  const I = amp * 1.45;
  c.save();
  c.globalCompositeOperation = "lighter";
  if (layer === "back") {
    const shX = lx + size * 0.56 - 10;
    const shY = ty + size * 0.305 + 14;
    const rg = c.createRadialGradient(shX, shY, 6, shX, shY, size * 0.45);
    rg.addColorStop(0, `rgba(240,240,244,${Math.min(0.24, 0.1 * I).toFixed(3)})`);
    rg.addColorStop(1, "rgba(0,0,0,0)");
    c.fillStyle = rg;
    c.beginPath();
    c.arc(shX, shY, size * 0.45, 0, Math.PI * 2);
    c.fill();

    for (let i = 0; i < HAORI_LANES.length; i++) {
      const ln = HAORI_LANES[i];
      const p = (t * (0.95 + i * 0.11) + i * 0.17) % 1;
      const alpha = Math.sin(p * Math.PI) * 0.48 * I;
      const xHead = lx + size * (0.95 - p * 0.72);
      const len = size * (0.32 + (i % 2) * 0.12);
      const y0 = ty + size * ln.sy + Math.sin(t * 3.2 + i) * 2.5;
      const y1 = ty + size * ln.ey + Math.cos(t * 2.8 + i) * 3.0;
      drawTaperedCurve(
        c,
        xHead,
        y0,
        xHead - len * 0.48,
        (y0 + y1) * 0.5 + ln.bend,
        xHead - len,
        y1,
        ln.w,
        alpha
      );
    }
  } else {
    for (let j = 0; j < 3; j++) {
      const fp = (t * (1.25 + j * 0.18) + j * 0.33) % 1;
      const fAlpha = Math.sin(fp * Math.PI) * 0.42 * I;
      const fx0 = lx + size * (0.94 - fp * 0.76);
      const fy0 = ty + size * (0.28 + j * 0.21);
      const fLen = size * 0.26;
      drawTaperedCurve(
        c,
        fx0,
        fy0,
        fx0 - fLen * 0.5,
        fy0 - 4 + j * 3,
        fx0 - fLen,
        fy0 + 2,
        1.05,
        fAlpha
      );
    }
    for (let k = 0; k < 12; k++) {
      const sd = AURA_SEEDS[k];
      const mp = (t * (0.75 + sd.a * 0.5) + sd.b) % 1;
      const mx = lx + size * (0.92 - mp * 0.94);
      const my = ty + size * (0.2 + sd.c * 0.68) + Math.sin(mp * 6 + sd.ph) * 3;
      const mOp = Math.min(0.88, Math.sin(mp * Math.PI) * 0.64 * I);
      c.fillStyle = `rgba(250,250,252,${mOp.toFixed(3)})`;
      c.beginPath();
      c.arc(mx, my, 0.75 + sd.d * 0.65, 0, Math.PI * 2);
      c.fill();
    }
  }
  c.restore();
}

function drawGoresanPedang(c: CanvasRenderingContext2D, slashElapsed: number) {
  if (slashElapsed < 180 || slashElapsed > 820) return;
  const x0 = CARD_W * 0.08;
  const y0 = CARD_H * 0.94;
  const x1 = CARD_W * 0.98;
  const y1 = CARD_H * 0.06;

  let cutP = 1;
  let alpha = 1;
  let flash = 0;
  if (slashElapsed < 400) {
    const p = (slashElapsed - 180) / 220;
    cutP = easeOutQuart(Math.min(1, p * 1.48));
    alpha = 1;
    flash = Math.max(0, (1 - p * 2.6) * 0.34);
  } else {
    const p2 = (slashElapsed - 400) / 420;
    cutP = 1;
    alpha = Math.max(0, 1 - p2 * 1.05);
  }

  const cx = lerp(x0, x1, cutP);
  const cy = lerp(y0, y1, cutP);
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy) || 1;
  const px = -dy / dist;
  const py = dx / dist;

  c.save();
  if (flash > 0.005) {
    c.fillStyle = `rgba(255,255,255,${flash.toFixed(3)})`;
    c.beginPath();
    c.roundRect(0, 0, CARD_W, CARD_H, 18);
    c.fill();
  }

  c.globalCompositeOperation = "lighter";
  c.globalAlpha = alpha * 0.94;
  c.shadowColor = "rgba(244,244,246,0.92)";
  c.shadowBlur = 14;

  const midX = lerp(x0, cx, 0.52);
  const midY = lerp(y0, cy, 0.52);
  const thick = 4.0 * alpha + 0.9;

  const ag = c.createLinearGradient(x0, y0, x1, y1);
  ag.addColorStop(0, "rgba(255,255,255,0)");
  ag.addColorStop(0.18, "rgba(232,232,238,0.85)");
  ag.addColorStop(0.55, "#ffffff");
  ag.addColorStop(0.88, "rgba(232,232,238,0.85)");
  ag.addColorStop(1, "rgba(255,255,255,0)");

  c.beginPath();
  c.moveTo(x0, y0);
  c.quadraticCurveTo(midX + px * thick, midY + py * thick, cx, cy);
  c.quadraticCurveTo(midX - px * thick, midY - py * thick, x0, y0);
  c.closePath();
  c.fillStyle = ag;
  c.fill();

  c.globalAlpha = alpha;
  c.shadowBlur = 5;
  const coreT = 1.45 * alpha + 0.25;
  c.beginPath();
  c.moveTo(x0, y0);
  c.quadraticCurveTo(midX + px * coreT, midY + py * coreT, cx, cy);
  c.quadraticCurveTo(midX - px * coreT, midY - py * coreT, x0, y0);
  c.closePath();
  c.fillStyle = "#ffffff";
  c.fill();

  c.globalAlpha = alpha * 0.56;
  c.strokeStyle = "#e4e4e7";
  c.lineWidth = 0.95;
  c.beginPath();
  c.moveTo(x0 + 26, y0 - 6);
  c.lineTo(lerp(x0 + 26, x1 - 12, cutP), lerp(y0 - 6, y1 + 14, cutP));
  c.moveTo(x0 + 10, y0 - 20);
  c.lineTo(lerp(x0 + 10, x1 - 28, cutP), lerp(y0 - 20, y1 + 2, cutP));
  c.stroke();

  if (slashElapsed >= 200 && slashElapsed < 650) {
    const sp = (slashElapsed - 200) / 450;
    c.globalAlpha = Math.max(0, 1 - sp * 1.25);
    c.lineCap = "round";
    const sparks = [
      { f: 0.22, vx: 20, vy: -18 },
      { f: 0.36, vx: 28, vy: 15 },
      { f: 0.5, vx: 34, vy: -20 },
      { f: 0.65, vx: 24, vy: 18 },
      { f: 0.8, vx: 30, vy: -14 },
      { f: 0.9, vx: 18, vy: 15 },
    ];
    for (let s = 0; s < sparks.length; s++) {
      if (cutP < sparks[s].f) continue;
      const sx = lerp(x0, x1, sparks[s].f) + sparks[s].vx * sp;
      const sy = lerp(y0, y1, sparks[s].f) + sparks[s].vy * sp;
      c.strokeStyle = s % 2 === 0 ? "#ffffff" : "#d4d4d8";
      c.lineWidth = s % 2 === 0 ? 1.4 : 1.0;
      c.beginPath();
      c.moveTo(sx, sy);
      c.lineTo(sx - sparks[s].vx * 0.28, sy - sparks[s].vy * 0.28);
      c.stroke();
    }
  }
  c.restore();
}

function drawTruncatedText(
  c: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxW: number
) {
  if (c.measureText(text).width <= maxW) {
    c.fillText(text, x, y);
    return;
  }
  let out = text;
  while (out.length > 4 && c.measureText(`${out}…`).width > maxW) {
    out = out.slice(0, -1);
  }
  c.fillText(`${out}…`, x, y);
}

export interface BitterLoadingScreenProps {
  /** Controlled progress 0..100; omit for smooth indeterminate progress (e.g. SSR loading.tsx). */
  progress?: number;
  /** Subtitle text under "Bitter AI". */
  statusText?: string;
  /** True right before entering workspace — unleashes the 820ms Hekireki Issen Slash + 37° Blade-Split Finale. */
  leaving?: boolean;
  className?: string;
}

/**
 * #1 Compact Horizontal (364×168) Obsidian Loading Card with:
 * - Seamless Ufotable Dark Seinen Zenitsu Ronin Kasa (Hekireki Issen → 50ms Impact Flash → Zanshin 37°)
 * - Layered Whispering Silver Ki Aura + living eye & koiguchi star-glints
 * - #3 Razor Comet Filament + % progress bar
 * - 37° Razor Goresan Pedang + Blade-Split Card Finale when entering workspace
 */
export function BitterLoadingScreen({
  progress,
  statusText = "Preparing workspace",
  leaving = false,
  className,
}: BitterLoadingScreenProps) {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const [canvasReady, setCanvasReady] = React.useState(false);
  const [backdropFading, setBackdropFading] = React.useState(false);

  const progressRef = React.useRef<number | undefined>(progress);
  const statusRef = React.useRef<string>(statusText);
  const leavingRef = React.useRef<boolean>(leaving);
  const slashStartedAtRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    progressRef.current = progress;
  }, [progress]);

  React.useEffect(() => {
    statusRef.current = statusText;
  }, [statusText]);

  React.useEffect(() => {
    leavingRef.current = leaving;
    if (leaving) {
      if (slashStartedAtRef.current === null) {
        slashStartedAtRef.current = performance.now();
      }
      const fadeTimer = window.setTimeout(() => {
        setBackdropFading(true);
      }, 540);
      return () => window.clearTimeout(fadeTimer);
    }
    slashStartedAtRef.current = null;
    setBackdropFading(false);
  }, [leaving]);

  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const buf = document.createElement("canvas");
    const bctx = buf.getContext("2d");
    if (!bctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    canvas.width = Math.round(WIN_W * dpr);
    canvas.height = Math.round(WIN_H * dpr);
    buf.width = Math.round(CARD_W * dpr);
    buf.height = Math.round(CARD_H * dpr);

    const imgStart = new Image();
    imgStart.src = "/splash/ronin-start.jpg";
    const imgSlash = new Image();
    imgSlash.src = "/splash/ronin-slash.jpg";

    const mountedAt = performance.now();
    let rafId = 0;
    let signaledReady = false;

    const tick = (now: number) => {
      const t = now * 0.001;
      const slashElapsed =
        slashStartedAtRef.current === null ? -1 : now - slashStartedAtRef.current;

      const controlled = typeof progressRef.current === "number";
      const pctVal =
        slashElapsed >= 0
          ? 100
          : controlled
            ? Math.max(6, Math.min(100, Math.round(progressRef.current as number)))
            : Math.min(
                92,
                Math.max(10, Math.round(10 + (1 - Math.pow(1 - Math.min(1, (now - mountedAt) / 2400), 2.1)) * 82))
              );

      bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      bctx.clearRect(0, 0, CARD_W, CARD_H);

      bctx.save();
      bctx.beginPath();
      bctx.roundRect(0.5, 0.5, CARD_W - 1, CARD_H - 1, 18);
      bctx.clip();

      // Exact #0F0F11 obsidian base matching Ronin JPEG corners seamlessly
      bctx.fillStyle = "#0F0F11";
      bctx.fillRect(0, 0, CARD_W, CARD_H);

      const sheen = bctx.createLinearGradient(18, 0, CARD_W - 18, 0);
      sheen.addColorStop(0, "transparent");
      sheen.addColorStop(0.5, "rgba(255,255,255,0.20)");
      sheen.addColorStop(1, "transparent");
      bctx.fillStyle = sheen;
      bctx.fillRect(0, 1, CARD_W, 1);

      const imgSize = 152;
      const cx = 79;
      const cy = CARD_H * 0.5 + 2;

      let sx = 0;
      let sy = 0;
      let useSlashImg = false;
      let auraAmp = 1.0;
      let eyeFlare = 0.42 + Math.sin(t * 3.1) * 0.16;
      let hiltFlare = 0.48 + Math.sin(t * 4.0 + 0.7) * 0.2;
      let impactInvert = false;
      let ghostTrail = 0;

      if (slashElapsed < 0) {
        // 100% static Zenitsu avatar during loading — zero bobbing, zero grow/shrink!
        sx = 0;
        sy = 0;
      } else if (slashElapsed < 150) {
        const cp = easeInOutCubic(slashElapsed / 150);
        sx = -4.5 * cp;
        sy = 2.5 * cp;
        auraAmp = 1.15 + 0.7 * cp;
        eyeFlare = 0.7 + 1.1 * Math.sin(cp * Math.PI);
        hiltFlare = 0.8 + 1.4 * Math.sin(cp * Math.PI);
      } else if (slashElapsed < 200) {
        impactInvert = true;
        useSlashImg = true;
        sx = 2.5;
        sy = -1.5;
        auraAmp = 1.8;
      } else if (slashElapsed < 430) {
        const dp = easeOutQuart((slashElapsed - 200) / 230);
        useSlashImg = true;
        sx = lerp(-8, 6, dp);
        sy = lerp(2, -1, dp);
        ghostTrail = 1 - dp;
        auraAmp = lerp(1.65, 1.0, dp);
        eyeFlare = lerp(1.1, 0.5, dp);
        hiltFlare = 0;
      } else {
        useSlashImg = true;
        const zp = clamp((slashElapsed - 430) / 380, 0, 1);
        sx = lerp(6, 4.5, zp);
        sy = lerp(-1, 0, zp);
        auraAmp = lerp(1.0, 0.7, zp);
        eyeFlare = 0.45;
        hiltFlare = 0;
      }

      const lx = cx + sx - imgSize * 0.5;
      const ty = cy + sy - imgSize * 0.5;

      drawHaoriSlipstreamAura(bctx, lx, ty, imgSize, t, auraAmp, "back");

      const activeImg = useSlashImg ? imgSlash : imgStart;
      if (activeImg.complete && activeImg.naturalWidth > 0) {
        if (!signaledReady) {
          signaledReady = true;
          setCanvasReady(true);
        }

        if (ghostTrail > 0.04) {
          bctx.save();
          bctx.globalCompositeOperation = "lighten";
          bctx.globalAlpha = ghostTrail * 0.28;
          bctx.drawImage(imgStart, lx - 11, ty + 1, imgSize, imgSize);
          bctx.globalAlpha = ghostTrail * 0.42;
          bctx.drawImage(imgSlash, lx - 5, ty, imgSize, imgSize);
          bctx.restore();
        }

        bctx.save();
        bctx.globalCompositeOperation = "lighten";
        bctx.drawImage(activeImg, lx, ty, imgSize, imgSize);
        bctx.restore();

        if (!useSlashImg) {
          drawStarGlint(bctx, lx + imgSize * 0.774, ty + imgSize * 0.29, 4.6 + eyeFlare * 3.4, Math.min(1, eyeFlare), t * 0.3);
          drawStarGlint(bctx, lx + imgSize * 0.6, ty + imgSize * 0.495, 7.2 + hiltFlare * 5.2, Math.min(1, hiltFlare), 0);
        } else {
          drawStarGlint(bctx, lx + imgSize * 0.602, ty + imgSize * 0.262, 4.8 + eyeFlare * 3.2, Math.min(1, eyeFlare), 0.2);
          const bGlint = slashElapsed < 650 ? clamp(1 - (slashElapsed - 200) / 450, 0, 1) : 0.25;
          drawStarGlint(bctx, lx + imgSize * 0.855, ty + imgSize * 0.205, 8.8 + bGlint * 7.2, bGlint, 0.64);
        }
      }

      drawHaoriSlipstreamAura(bctx, lx, ty, imgSize, t, auraAmp, "front");

      const rx = 158;
      const rw = CARD_W - rx - 20;
      const midY = CARD_H * 0.5;

      bctx.fillStyle = "#f7f7fa";
      bctx.font = '700 16px -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif';
      bctx.textBaseline = "alphabetic";
      bctx.fillText("Bitter AI", rx, midY - 15);

      bctx.fillStyle = "#9597a6";
      bctx.font = '450 11.5px -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif';
      drawTruncatedText(bctx, statusRef.current || "Preparing workspace", rx, midY + 5, rw);

      const barY = midY + 23;
      const pctAreaW = 34;
      const trackW = rw - pctAreaW - 8;
      const fillW = Math.max(4, trackW * (pctVal / 100));

      bctx.fillStyle = "rgba(255,255,255,0.10)";
      bctx.beginPath();
      bctx.roundRect(rx, barY, trackW, 3, 2);
      bctx.fill();

      const fg = bctx.createLinearGradient(rx, barY, rx + fillW, barY);
      fg.addColorStop(0, "rgba(255,255,255,0.22)");
      fg.addColorStop(0.75, "rgba(244,244,246,0.88)");
      fg.addColorStop(1, "#ffffff");
      bctx.fillStyle = fg;
      bctx.beginPath();
      bctx.roundRect(rx, barY, fillW, 3, 2);
      bctx.fill();

      bctx.save();
      bctx.shadowColor = "rgba(255,255,255,0.90)";
      bctx.shadowBlur = 9;
      bctx.fillStyle = "#ffffff";
      bctx.beginPath();
      bctx.arc(rx + fillW, barY + 1.5, 2.7, 0, Math.PI * 2);
      bctx.fill();
      bctx.restore();

      bctx.fillStyle = "rgba(244,244,248,0.88)";
      bctx.font = '600 10.5px ui-monospace, "Cascadia Code", Consolas, monospace';
      bctx.textAlign = "right";
      bctx.fillText(controlled || slashElapsed >= 0 ? `${pctVal}%` : "…", rx + rw, barY + 5);
      bctx.textAlign = "left";

      if (impactInvert) {
        bctx.save();
        bctx.globalCompositeOperation = "difference";
        bctx.fillStyle = "rgba(255,255,255,0.88)";
        bctx.fillRect(0, 0, CARD_W, CARD_H);
        bctx.restore();
      }

      bctx.strokeStyle = "rgba(255,255,255,0.12)";
      bctx.lineWidth = 1;
      bctx.beginPath();
      bctx.roundRect(0.5, 0.5, CARD_W - 1, CARD_H - 1, 18);
      bctx.stroke();
      bctx.restore();

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, WIN_W, WIN_H);

      let recoilX = 0;
      let recoilY = 0;
      if (slashElapsed >= 190 && slashElapsed < 380) {
        const rp = (slashElapsed - 190) / 190;
        const mag = (1 - rp) * 2.8;
        recoilX = Math.sin(rp * Math.PI * 3.5) * mag;
        recoilY = Math.cos(rp * Math.PI * 2.5) * mag * 0.65;
      }

      let gAlpha = 1;
      if (slashElapsed >= 560) {
        const ep = clamp((slashElapsed - 560) / 240, 0, 1);
        gAlpha = 1 - ep;
      }

      if (gAlpha > 0.005) {
        ctx.save();
        ctx.globalAlpha = gAlpha;
        ctx.translate(PAD_X + recoilX, PAD_Y + recoilY);

        if (slashElapsed >= 330) {
          const sp = easeOutQuart(clamp((slashElapsed - 330) / 460, 0, 1));
          const shift = sp * 10.5;
          const x0 = CARD_W * 0.08;
          const y0 = CARD_H * 0.94;
          const x1 = CARD_W * 0.98;
          const y1 = CARD_H * 0.06;

          ctx.save();
          ctx.shadowColor = "rgba(0,0,0,0.48)";
          ctx.shadowBlur = 18;
          ctx.shadowOffsetY = 6;
          ctx.beginPath();
          ctx.moveTo(-24, -24);
          ctx.lineTo(CARD_W + 24, -24);
          ctx.lineTo(x1, y1);
          ctx.lineTo(x0, y0);
          ctx.lineTo(-24, CARD_H + 24);
          ctx.closePath();
          ctx.clip();
          ctx.drawImage(buf, -shift * 0.7, -shift * 0.48, CARD_W, CARD_H);
          ctx.restore();

          ctx.save();
          ctx.shadowColor = "rgba(0,0,0,0.48)";
          ctx.shadowBlur = 18;
          ctx.shadowOffsetY = 6;
          ctx.beginPath();
          ctx.moveTo(CARD_W + 24, -24);
          ctx.lineTo(CARD_W + 24, CARD_H + 24);
          ctx.lineTo(-24, CARD_H + 24);
          ctx.lineTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.closePath();
          ctx.clip();
          ctx.drawImage(buf, shift * 0.7, shift * 0.48, CARD_W, CARD_H);
          ctx.restore();
        } else {
          ctx.save();
          ctx.shadowColor = "rgba(0,0,0,0.52)";
          ctx.shadowBlur = 18;
          ctx.shadowOffsetY = 6;
          ctx.drawImage(buf, 0, 0, CARD_W, CARD_H);
          ctx.restore();
        }

        drawGoresanPedang(ctx, slashElapsed);
        ctx.restore();
      }

      if (slashElapsed < 840) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, []);

  const isControlled = typeof progress === "number";
  const clamped = isControlled ? Math.max(6, Math.min(100, Math.round(progress))) : 0;

  return (
    <div
      role="status"
      aria-busy={!leaving}
      aria-label="Loading Bitter AI workspace"
      data-tauri-drag-region="deep"
      className={cn(
        "bitter-loading-motion fixed inset-0 z-[1200] flex items-center justify-center bg-background p-4 text-foreground select-none transition-opacity duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)]",
        backdropFading && "pointer-events-none opacity-0",
        className
      )}
    >
      <span className="sr-only">Loading Bitter AI workspace</span>

      <div className="relative flex h-[200px] w-[396px] max-w-full items-center justify-center">
        {/* Instant SSR Frame-0 Fallback Card (zero blank flash prior to hydration) */}
        {!canvasReady && (
          <div className="flex h-[168px] w-[364px] max-w-full flex-row items-center overflow-hidden rounded-[18px] border border-white/[0.12] bg-[#0F0F11] pr-5 pl-2 shadow-[0_14px_34px_rgba(0,0,0,0.54)]">
            <div className="flex h-[152px] w-[152px] shrink-0 items-center justify-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/splash/ronin-start.jpg"
                alt=""
                width={152}
                height={152}
                className="h-[152px] w-[152px] object-contain mix-blend-lighten"
              />
            </div>
            <div className="flex min-w-0 flex-1 flex-col justify-center">
              <div className="text-[16px] leading-tight font-bold tracking-[-0.015em] text-[#f7f7fa]">
                Bitter AI
              </div>
              <div className="mt-1 truncate text-[11.5px] text-[#9597a6]">{statusText}</div>
              <div aria-hidden="true" className="mt-4 flex items-center gap-2">
                <div className="relative h-[3px] flex-1 rounded-full bg-white/[0.10]">
                  <div
                    className={cn(
                      "relative h-full rounded-full bg-gradient-to-r from-white/25 via-zinc-200 to-white",
                      !isControlled && "bitter-wise-moose-bar"
                    )}
                    style={isControlled ? { width: `${clamped}%` } : undefined}
                  >
                    <span className="bitter-comet-head absolute -right-[2px] top-1/2 h-[6px] w-[6px] rounded-full bg-white shadow-[0_0_9px_rgba(255,255,255,0.90)]" />
                  </div>
                </div>
                <span className="min-w-[30px] text-right font-mono text-[10.5px] font-semibold text-white/88 tabular-nums">
                  {isControlled ? `${clamped}%` : "…"}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Live 60fps High-DPI Canvas (Whispering Silver Ki Aura + Hekireki Slash + 37° Blade Split) */}
        <canvas
          ref={canvasRef}
          width={WIN_W}
          height={WIN_H}
          className={cn(
            "block h-[200px] w-[396px] max-w-full",
            !canvasReady && "pointer-events-none absolute inset-0 opacity-0"
          )}
        />
      </div>
    </div>
  );
}
