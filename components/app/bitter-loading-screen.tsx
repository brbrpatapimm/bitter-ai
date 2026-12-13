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
  c.globalAlpha = alpha;
  c.shadowColor = "rgba(220,234,255,0.95)";
  c.shadowBlur = 9;
  c.fillStyle = "#ffffff";
  const thin = Math.max(0.8, radius * 0.09);
  c.beginPath();
  c.moveTo(-radius * 1.35, 0);
  c.lineTo(-thin, -thin);
  c.lineTo(0, -radius * 0.92);
  c.lineTo(thin, -thin);
  c.lineTo(radius * 1.35, 0);
  c.lineTo(thin, thin);
  c.lineTo(0, radius * 0.92);
  c.lineTo(-thin, thin);
  c.closePath();
  c.fill();
  c.beginPath();
  c.arc(0, 0, Math.max(1.1, radius * 0.14), 0, Math.PI * 2);
  c.fill();
  c.restore();
}

function drawWhisperAura(
  c: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  t: number,
  amp: number,
  layer: "back" | "front"
) {
  c.save();
  c.globalCompositeOperation = "lighter";
  if (layer === "back") {
    const rg = c.createRadialGradient(cx, cy + size * 0.04, size * 0.06, cx, cy, size * 0.55);
    rg.addColorStop(0, `rgba(210,224,245,${(0.085 * amp).toFixed(3)})`);
    rg.addColorStop(0.55, `rgba(180,198,228,${(0.026 * amp).toFixed(3)})`);
    rg.addColorStop(1, "rgba(0,0,0,0)");
    c.fillStyle = rg;
    c.beginPath();
    c.arc(cx, cy, size * 0.56, 0, Math.PI * 2);
    c.fill();

    for (let i = 0; i < 5; i++) {
      const phase = (t * (0.95 + i * 0.17) + i * 1.37) % 1;
      const op = Math.sin(phase * Math.PI) * 0.24 * amp;
      const ang = -0.75 + (i / 4) * 1.5;
      const x0 = cx + Math.sin(ang) * size * 0.28 - phase * size * 0.18;
      const y0 = cy + size * 0.36 - phase * size * 0.44;
      const len = size * (0.18 + (i % 3) * 0.07);
      const sway = Math.sin(t * 7.4 + i * 2.1) * 4.8;
      const lg = c.createLinearGradient(x0, y0, x0 - len * 0.7, y0 - len);
      lg.addColorStop(0, "rgba(255,255,255,0)");
      lg.addColorStop(0.5, `rgba(226,236,255,${op.toFixed(3)})`);
      lg.addColorStop(1, "rgba(255,255,255,0)");
      c.strokeStyle = lg;
      c.lineWidth = 0.9;
      c.lineCap = "round";
      c.beginPath();
      c.moveTo(x0, y0);
      c.quadraticCurveTo(x0 - len * 0.25 + sway, y0 - len * 0.52, x0 - len * 0.65 - sway * 0.4, y0 - len);
      c.stroke();
    }
  } else {
    for (let j = 0; j < 3; j++) {
      const sp = (t * (1.42 + j * 0.28) + j * 0.33) % 1;
      const wOp = Math.sin(sp * Math.PI) * 0.28 * amp;
      const sx = cx + size * 0.42 - sp * size * 0.86;
      const sy = cy - size * 0.22 + j * (size * 0.19) + Math.sin(sp * Math.PI) * 4.5;
      const wLen = size * (0.2 + (j % 2) * 0.09);
      const g = c.createLinearGradient(sx, sy, sx - wLen, sy + 4);
      g.addColorStop(0, "rgba(255,255,255,0)");
      g.addColorStop(0.45, `rgba(238,244,255,${wOp.toFixed(3)})`);
      g.addColorStop(1, "rgba(255,255,255,0)");
      c.strokeStyle = g;
      c.lineWidth = j % 2 === 0 ? 1.0 : 0.75;
      c.lineCap = "round";
      c.beginPath();
      c.moveTo(sx, sy);
      c.quadraticCurveTo(sx - wLen * 0.5, sy - 3.2, sx - wLen, sy + 2.2);
      c.stroke();
    }
    for (let k = 0; k < 6; k++) {
      const p = (t * (0.65 + (k % 4) * 0.22) + k * 0.19) % 1;
      const px = cx + size * 0.34 - p * size * 0.78 + Math.sin(t * 5 + k) * 3;
      const py = cy + size * 0.4 - p * size * 0.58;
      const sOp = Math.sin(p * Math.PI) * 0.76 * amp;
      c.fillStyle = `rgba(244,248,255,${sOp.toFixed(3)})`;
      c.beginPath();
      c.arc(px, py, k % 3 === 0 ? 1.2 : 0.85, 0, Math.PI * 2);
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
  c.shadowColor = "rgba(210,228,255,0.95)";
  c.shadowBlur = 15;

  const midX = lerp(x0, cx, 0.52);
  const midY = lerp(y0, cy, 0.52);
  const thick = 4.2 * alpha + 1.0;

  const ag = c.createLinearGradient(x0, y0, x1, y1);
  ag.addColorStop(0, "rgba(255,255,255,0)");
  ag.addColorStop(0.18, "rgba(205,222,255,0.86)");
  ag.addColorStop(0.55, "#ffffff");
  ag.addColorStop(0.88, "rgba(205,222,255,0.86)");
  ag.addColorStop(1, "rgba(255,255,255,0)");

  c.beginPath();
  c.moveTo(x0, y0);
  c.quadraticCurveTo(midX + px * thick, midY + py * thick, cx, cy);
  c.quadraticCurveTo(midX - px * thick, midY - py * thick, x0, y0);
  c.closePath();
  c.fillStyle = ag;
  c.fill();

  c.globalAlpha = alpha;
  c.shadowBlur = 6;
  const coreT = 1.55 * alpha + 0.3;
  c.beginPath();
  c.moveTo(x0, y0);
  c.quadraticCurveTo(midX + px * coreT, midY + py * coreT, cx, cy);
  c.quadraticCurveTo(midX - px * coreT, midY - py * coreT, x0, y0);
  c.closePath();
  c.fillStyle = "#ffffff";
  c.fill();

  c.globalAlpha = alpha * 0.58;
  c.strokeStyle = "#dce8ff";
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
      c.strokeStyle = s % 2 === 0 ? "#ffffff" : "#c6d8ff";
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
      let scale = 1.0;
      let useSlashImg = false;
      let auraAmp = 0.86 + Math.sin(t * 4.2) * 0.14;
      let eyeFlare = 0.42 + Math.sin(t * 3.8) * 0.22;
      let hiltFlare = 0.48 + Math.sin(t * 5.2 + 0.8) * 0.24;
      let impactInvert = false;
      let ghostTrail = 0;

      if (slashElapsed < 0) {
        sy = Math.sin(t * 4.4) * 1.1;
        scale = 1 + Math.sin(t * 4.4) * 0.008;
      } else if (slashElapsed < 150) {
        const cp = easeInOutCubic(slashElapsed / 150);
        sx = -5.5 * cp;
        sy = 3.5 * cp;
        scale = 1 + 0.03 * cp;
        auraAmp = 1.2 + 0.85 * cp;
        eyeFlare = 0.7 + 1.2 * Math.sin(cp * Math.PI);
        hiltFlare = 0.8 + 1.5 * Math.sin(cp * Math.PI);
      } else if (slashElapsed < 200) {
        impactInvert = true;
        useSlashImg = true;
        sx = 3;
        sy = -2;
        scale = 1.045;
        auraAmp = 2.0;
      } else if (slashElapsed < 430) {
        const dp = easeOutQuart((slashElapsed - 200) / 230);
        useSlashImg = true;
        sx = lerp(-10, 7, dp);
        sy = lerp(3, -1.5, dp);
        scale = lerp(1.06, 1.015, dp);
        ghostTrail = 1 - dp;
        auraAmp = lerp(1.85, 1.05, dp);
        eyeFlare = lerp(1.2, 0.55, dp);
        hiltFlare = 0;
      } else {
        useSlashImg = true;
        const zp = clamp((slashElapsed - 430) / 380, 0, 1);
        sx = lerp(7, 5, zp);
        sy = lerp(-1.5, 0, zp);
        scale = 1.015;
        auraAmp = lerp(1.05, 0.7, zp);
        eyeFlare = 0.45;
        hiltFlare = 0;
      }

      drawWhisperAura(bctx, cx + sx, cy + sy, imgSize, t, auraAmp, "back");

      const activeImg = useSlashImg ? imgSlash : imgStart;
      if (activeImg.complete && activeImg.naturalWidth > 0) {
        if (!signaledReady) {
          signaledReady = true;
          setCanvasReady(true);
        }
        const drawW = imgSize * scale;
        const drawH = imgSize * scale;

        if (ghostTrail > 0.04) {
          bctx.save();
          bctx.globalCompositeOperation = "lighten";
          bctx.globalAlpha = ghostTrail * 0.28;
          bctx.drawImage(imgStart, cx + sx - 12 - drawW * 0.5, cy + sy + 1 - drawH * 0.5, drawW, drawH);
          bctx.globalAlpha = ghostTrail * 0.42;
          bctx.drawImage(imgSlash, cx + sx - 5.5 - drawW * 0.5, cy + sy - drawH * 0.5, drawW, drawH);
          bctx.restore();
        }

        bctx.save();
        bctx.globalCompositeOperation = "lighten";
        bctx.drawImage(activeImg, cx + sx - drawW * 0.5, cy + sy - drawH * 0.5, drawW, drawH);
        bctx.restore();

        const lx = cx + sx - drawW * 0.5;
        const ty = cy + sy - drawH * 0.5;
        if (!useSlashImg) {
          drawStarGlint(bctx, lx + drawW * 0.774, ty + drawH * 0.29, 5.8 + eyeFlare * 4.2, Math.min(1, eyeFlare), t * 0.4);
          drawStarGlint(bctx, lx + drawW * 0.6, ty + drawH * 0.495, 8.2 + hiltFlare * 7.0, Math.min(1, hiltFlare), 0);
        } else {
          drawStarGlint(bctx, lx + drawW * 0.602, ty + drawH * 0.262, 5.2 + eyeFlare * 3.8, Math.min(1, eyeFlare), 0.2);
          const bGlint = slashElapsed < 650 ? clamp(1 - (slashElapsed - 200) / 450, 0, 1) : 0.26;
          drawStarGlint(bctx, lx + drawW * 0.855, ty + drawH * 0.205, 9.5 + bGlint * 8.5, bGlint, 0.64);
        }
      }

      drawWhisperAura(bctx, cx + sx, cy + sy, imgSize, t, auraAmp, "front");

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
      fg.addColorStop(0, "rgba(255,255,255,0.24)");
      fg.addColorStop(0.75, "rgba(232,238,250,0.88)");
      fg.addColorStop(1, "#ffffff");
      bctx.fillStyle = fg;
      bctx.beginPath();
      bctx.roundRect(rx, barY, fillW, 3, 2);
      bctx.fill();

      bctx.save();
      bctx.shadowColor = "rgba(225,238,255,0.92)";
      bctx.shadowBlur = 10;
      bctx.fillStyle = "#ffffff";
      bctx.beginPath();
      bctx.arc(rx + fillW, barY + 1.5, 2.9 + Math.sin(t * 4.8) * 0.3, 0, Math.PI * 2);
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
      let gScale = 1;
      if (slashElapsed >= 560) {
        const ep = clamp((slashElapsed - 560) / 240, 0, 1);
        gAlpha = 1 - ep;
        gScale = 1 + ep * 0.024;
      }

      if (gAlpha > 0.005) {
        ctx.save();
        ctx.globalAlpha = gAlpha;
        ctx.translate(PAD_X + CARD_W * 0.5 + recoilX, PAD_Y + CARD_H * 0.5 + recoilY);
        ctx.scale(gScale, gScale);
        ctx.translate(-CARD_W * 0.5, -CARD_H * 0.5);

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
                    <span className="bitter-comet-head absolute -right-[2px] top-1/2 h-[6px] w-[6px] rounded-full bg-white shadow-[0_0_10px_rgba(225,238,255,0.92)]" />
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
