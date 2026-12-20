import {
  CARD_H,
  CARD_W,
  PAD_X,
  PAD_Y,
  WIN_H,
  WIN_W,
  clamp,
  drawGoresanPedang,
  drawHaoriSlipstreamAura,
  drawStarGlint,
  drawTruncatedText,
  easeInOutCubic,
  easeOutQuart,
  lerp,
} from "@/components/app/loading/canvas-fx";

interface PoseState {
  sx: number;
  sy: number;
  useSlashImg: boolean;
  auraAmp: number;
  eyeFlare: number;
  hiltFlare: number;
  impactInvert: boolean;
  ghostTrail: number;
}

function computeRoninPose(t: number, slashElapsed: number): PoseState {
  const base: PoseState = {
    sx: 0,
    sy: 0,
    useSlashImg: false,
    auraAmp: 1.0,
    eyeFlare: 0.42 + Math.sin(t * 3.1) * 0.16,
    hiltFlare: 0.48 + Math.sin(t * 4.0 + 0.7) * 0.2,
    impactInvert: false,
    ghostTrail: 0,
  };
  if (slashElapsed < 0) return base;
  if (slashElapsed < 150) {
    const cp = easeInOutCubic(slashElapsed / 150);
    return {
      ...base,
      sx: -4.5 * cp,
      sy: 2.5 * cp,
      auraAmp: 1.15 + 0.7 * cp,
      eyeFlare: 0.7 + 1.1 * Math.sin(cp * Math.PI),
      hiltFlare: 0.8 + 1.4 * Math.sin(cp * Math.PI),
    };
  }
  if (slashElapsed < 200) {
    return { ...base, impactInvert: true, useSlashImg: true, sx: 2.5, sy: -1.5, auraAmp: 1.8 };
  }
  if (slashElapsed < 430) {
    const dp = easeOutQuart((slashElapsed - 200) / 230);
    return {
      ...base,
      useSlashImg: true,
      sx: lerp(-8, 6, dp),
      sy: lerp(2, -1, dp),
      ghostTrail: 1 - dp,
      auraAmp: lerp(1.65, 1.0, dp),
      eyeFlare: lerp(1.1, 0.5, dp),
      hiltFlare: 0,
    };
  }
  const zp = clamp((slashElapsed - 430) / 380, 0, 1);
  return {
    ...base,
    useSlashImg: true,
    sx: lerp(6, 4.5, zp),
    sy: lerp(-1, 0, zp),
    auraAmp: lerp(1.0, 0.7, zp),
    eyeFlare: 0.45,
    hiltFlare: 0,
  };
}

function drawCardProgressAndText(
  bctx: CanvasRenderingContext2D,
  statusText: string,
  pctVal: number,
  showNumericPct: boolean
) {
  const rx = 158;
  const rw = CARD_W - rx - 20;
  const midY = CARD_H * 0.5;

  bctx.fillStyle = "#f7f7fa";
  bctx.font = '700 16px -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif';
  bctx.textBaseline = "alphabetic";
  bctx.fillText("Bitter AI", rx, midY - 15);

  bctx.fillStyle = "#9597a6";
  bctx.font = '450 11.5px -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif';
  drawTruncatedText(bctx, statusText || "Preparing workspace", rx, midY + 5, rw);

  const barY = midY + 23;
  const trackW = rw - 34 - 8;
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
  bctx.fillText(showNumericPct ? `${pctVal}%` : "…", rx + rw, barY + 5);
  bctx.textAlign = "left";
}

function compositeToMainCanvas(
  ctx: CanvasRenderingContext2D,
  buf: HTMLCanvasElement,
  dpr: number,
  slashElapsed: number
) {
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

  const gAlpha = slashElapsed >= 560 ? 1 - clamp((slashElapsed - 560) / 240, 0, 1) : 1;
  if (gAlpha <= 0.005) return;

  ctx.save();
  ctx.globalAlpha = gAlpha;
  ctx.translate(PAD_X + recoilX, PAD_Y + recoilY);

  if (slashElapsed >= 330) {
    const shift = easeOutQuart(clamp((slashElapsed - 330) / 460, 0, 1)) * 10.5;
    const x0 = CARD_W * 0.08;
    const y0 = CARD_H * 0.94;
    const x1 = CARD_W * 0.98;
    const y1 = CARD_H * 0.06;

    const drawSplitHalf = (points: Array<[number, number]>, dx: number, dy: number) => {
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.48)";
      ctx.shadowBlur = 18;
      ctx.shadowOffsetY = 6;
      ctx.beginPath();
      ctx.moveTo(points[0][0], points[0][1]);
      for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1]);
      ctx.closePath();
      ctx.clip();
      ctx.drawImage(buf, dx, dy, CARD_W, CARD_H);
      ctx.restore();
    };

    drawSplitHalf([[-24, -24], [CARD_W + 24, -24], [x1, y1], [x0, y0], [-24, CARD_H + 24]], -shift * 0.7, -shift * 0.48);
    drawSplitHalf([[CARD_W + 24, -24], [CARD_W + 24, CARD_H + 24], [-24, CARD_H + 24], [x0, y0], [x1, y1]], shift * 0.7, shift * 0.48);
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

export function renderLoadingCardFrame(params: {
  ctx: CanvasRenderingContext2D;
  bctx: CanvasRenderingContext2D;
  buf: HTMLCanvasElement;
  dpr: number;
  now: number;
  mountedAt: number;
  slashElapsed: number;
  progress: number | undefined;
  statusText: string;
  imgStart: HTMLImageElement;
  imgSlash: HTMLImageElement;
  onImageReady: () => void;
}) {
  const { ctx, bctx, buf, dpr, now, mountedAt, slashElapsed, progress, statusText, imgStart, imgSlash, onImageReady } = params;
  const t = now * 0.001;
  const controlled = typeof progress === "number";
  const pctVal =
    slashElapsed >= 0
      ? 100
      : controlled
        ? Math.max(6, Math.min(100, Math.round(progress)))
        : Math.min(92, Math.max(10, Math.round(10 + (1 - Math.pow(1 - Math.min(1, (now - mountedAt) / 2400), 2.1)) * 82)));

  bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  bctx.clearRect(0, 0, CARD_W, CARD_H);
  bctx.save();
  bctx.beginPath();
  bctx.roundRect(0.5, 0.5, CARD_W - 1, CARD_H - 1, 18);
  bctx.clip();

  bctx.fillStyle = "#0F0F11";
  bctx.fillRect(0, 0, CARD_W, CARD_H);

  const sheen = bctx.createLinearGradient(18, 0, CARD_W - 18, 0);
  sheen.addColorStop(0, "transparent");
  sheen.addColorStop(0.5, "rgba(255,255,255,0.20)");
  sheen.addColorStop(1, "transparent");
  bctx.fillStyle = sheen;
  bctx.fillRect(0, 1, CARD_W, 1);

  const pose = computeRoninPose(t, slashElapsed);
  const imgSize = 152;
  const lx = 79 + pose.sx - imgSize * 0.5;
  const ty = CARD_H * 0.5 + 2 + pose.sy - imgSize * 0.5;

  drawHaoriSlipstreamAura(bctx, { lx, ty, size: imgSize, t, amp: pose.auraAmp, layer: "back" });

  const activeImg = pose.useSlashImg ? imgSlash : imgStart;
  if (activeImg.complete && activeImg.naturalWidth > 0) {
    onImageReady();
    if (pose.ghostTrail > 0.04) {
      bctx.save();
      bctx.globalCompositeOperation = "lighten";
      bctx.globalAlpha = pose.ghostTrail * 0.28;
      bctx.drawImage(imgStart, lx - 11, ty + 1, imgSize, imgSize);
      bctx.globalAlpha = pose.ghostTrail * 0.42;
      bctx.drawImage(imgSlash, lx - 5, ty, imgSize, imgSize);
      bctx.restore();
    }
    bctx.save();
    bctx.globalCompositeOperation = "lighten";
    bctx.drawImage(activeImg, lx, ty, imgSize, imgSize);
    bctx.restore();

    if (!pose.useSlashImg) {
      drawStarGlint(bctx, { x: lx + imgSize * 0.774, y: ty + imgSize * 0.29, radius: 4.6 + pose.eyeFlare * 3.4, alpha: Math.min(1, pose.eyeFlare), rot: t * 0.3 });
      drawStarGlint(bctx, { x: lx + imgSize * 0.6, y: ty + imgSize * 0.495, radius: 7.2 + pose.hiltFlare * 5.2, alpha: Math.min(1, pose.hiltFlare) });
    } else {
      drawStarGlint(bctx, { x: lx + imgSize * 0.602, y: ty + imgSize * 0.262, radius: 4.8 + pose.eyeFlare * 3.2, alpha: Math.min(1, pose.eyeFlare), rot: 0.2 });
      const bGlint = slashElapsed < 650 ? clamp(1 - (slashElapsed - 200) / 450, 0, 1) : 0.25;
      drawStarGlint(bctx, { x: lx + imgSize * 0.855, y: ty + imgSize * 0.205, radius: 8.8 + bGlint * 7.2, alpha: bGlint, rot: 0.64 });
    }
  }

  drawHaoriSlipstreamAura(bctx, { lx, ty, size: imgSize, t, amp: pose.auraAmp, layer: "front" });
  drawCardProgressAndText(bctx, statusText, pctVal, controlled || slashElapsed >= 0);

  if (pose.impactInvert) {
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

  compositeToMainCanvas(ctx, buf, dpr, slashElapsed);
}
