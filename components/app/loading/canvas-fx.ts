export const WIN_W = 396;
export const WIN_H = 200;
export const PAD_X = 16;
export const PAD_Y = 16;
export const CARD_W = 364;
export const CARD_H = 168;

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function easeOutQuart(x: number): number {
  return 1 - Math.pow(1 - clamp(x, 0, 1), 4);
}

export function easeInOutCubic(x: number): number {
  const c = clamp(x, 0, 1);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

export function drawStarGlint(
  c: CanvasRenderingContext2D,
  opts: { x: number; y: number; radius: number; alpha: number; rot?: number }
) {
  const { x, y, radius, alpha, rot = 0 } = opts;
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
  opts: {
    x0: number; y0: number; cx1: number; cy1: number;
    x1: number; y1: number; width: number; alpha: number;
  }
) {
  const { x0, y0, cx1, cy1, x1, y1, width, alpha } = opts;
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

export function drawHaoriSlipstreamAura(
  c: CanvasRenderingContext2D,
  opts: { lx: number; ty: number; size: number; t: number; amp: number; layer: "back" | "front" }
) {
  const { lx, ty, size, t, amp, layer } = opts;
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
      drawTaperedCurve(c, {
        x0: xHead, y0, cx1: xHead - len * 0.48, cy1: (y0 + y1) * 0.5 + ln.bend,
        x1: xHead - len, y1, width: ln.w, alpha,
      });
    }
  } else {
    for (let j = 0; j < 3; j++) {
      const fp = (t * (1.25 + j * 0.18) + j * 0.33) % 1;
      const fx0 = lx + size * (0.94 - fp * 0.76);
      const fy0 = ty + size * (0.28 + j * 0.21);
      const fLen = size * 0.26;
      drawTaperedCurve(c, {
        x0: fx0, y0: fy0, cx1: fx0 - fLen * 0.5, cy1: fy0 - 4 + j * 3,
        x1: fx0 - fLen, y1: fy0 + 2, width: 1.05, alpha: Math.sin(fp * Math.PI) * 0.42 * I,
      });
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

export function drawGoresanPedang(c: CanvasRenderingContext2D, slashElapsed: number) {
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
    flash = Math.max(0, (1 - p * 2.6) * 0.34);
  } else {
    alpha = Math.max(0, 1 - ((slashElapsed - 400) / 420) * 1.05);
  }

  const cx = lerp(x0, x1, cutP);
  const cy = lerp(y0, y1, cutP);
  const dist = Math.hypot(x1 - x0, y1 - y0) || 1;
  const px = -(y1 - y0) / dist;
  const py = (x1 - x0) / dist;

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
      { f: 0.22, vx: 20, vy: -18 }, { f: 0.36, vx: 28, vy: 15 },
      { f: 0.5, vx: 34, vy: -20 }, { f: 0.65, vx: 24, vy: 18 },
      { f: 0.8, vx: 30, vy: -14 }, { f: 0.9, vx: 18, vy: 15 },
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

export function drawTruncatedText(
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
