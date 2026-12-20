import "server-only";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import type { VideoKeyframe, VideoKeyframesResult } from "./types";

export function isVideoFileName(fileName: string, mimeType?: string): boolean {
  if (mimeType && mimeType.toLowerCase().startsWith("video/")) return true;
  return /\.(mp4|mov|webm|mkv|avi|m4v)$/i.test((fileName || "").trim());
}

const EXTRACT_VIDEO_KEYFRAMES_PY = `
import base64, json, sys
import cv2

video_path, max_frames, max_dim, quality = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
cap = cv2.VideoCapture(video_path)
if not cap.isOpened():
    print(json.dumps({"ok": False, "error": "Could not open video file with OpenCV"}))
    sys.exit(0)

fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
duration_sec = (frame_count / fps) if (fps > 0 and frame_count > 0) else 0.0

if frame_count <= 0:
    sampled = []
    idx = 0
    while len(sampled) < max_frames and idx < 600:
        ok, fr = cap.read()
        if not ok:
            break
        if idx % 15 == 0:
            sampled.append((idx, fr))
        idx += 1
    cap.release()
    indices_and_frames = sampled
else:
    if frame_count <= max_frames:
        target_indices = list(range(frame_count))
    else:
        end_idx = max(0, frame_count - 1)
        target_indices = sorted(set(int(round(i * end_idx / max(1, max_frames - 1))) for i in range(max_frames)))
    indices_and_frames = []
    for fidx in target_indices:
        cap.set(cv2.CAP_PROP_POS_FRAMES, fidx)
        ok, fr = cap.read()
        if ok and fr is not None:
            indices_and_frames.append((fidx, fr))
    cap.release()

frames_out = []
for out_i, (fidx, fr) in enumerate(indices_and_frames):
    fh, fw = fr.shape[:2]
    scale = min(1.0, float(max_dim) / float(max(fw, fh, 1)))
    if scale < 1.0:
        fr = cv2.resize(fr, (max(1, int(fw * scale)), max(1, int(fh * scale))), interpolation=cv2.INTER_AREA)
        fh, fw = fr.shape[:2]
    ok_enc, buf = cv2.imencode(".jpg", fr, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    if not ok_enc:
        continue
    b64 = base64.b64encode(buf.tobytes()).decode("ascii")
    ts = (fidx / fps) if fps > 0 else float(out_i)
    mins = int(ts // 60)
    secs = ts - mins * 60
    frames_out.append({
        "index": out_i + 1, "timestampSec": round(ts, 2), "timestampLabel": f"{mins:02d}:{secs:04.1f}",
        "width": fw, "height": fh, "dataUrl": f"data:image/jpeg;base64,{b64}",
    })

print(json.dumps({
    "ok": len(frames_out) > 0, "durationSec": round(duration_sec, 2), "fps": round(fps, 2),
    "frameCount": frame_count, "width": width, "height": height, "frames": frames_out,
    "error": None if len(frames_out) > 0 else "No decodable frames found in video",
}))
`;

export function extractVideoKeyframes(
  videoPath: string,
  options: { maxFrames?: number; maxDim?: number; quality?: number } = {}
): VideoKeyframesResult {
  const maxFrames = Math.min(Math.max(options.maxFrames ?? 6, 2), 10);
  const maxDim = Math.min(Math.max(options.maxDim ?? 960, 320), 1440);
  const quality = Math.min(Math.max(options.quality ?? 80, 50), 95);

  if (!videoPath || !fs.existsSync(videoPath)) {
    return { ok: false, path: videoPath, frames: [], error: `Video file not found: ${videoPath}` };
  }

  try {
    const proc = spawnSync(
      "python",
      ["-c", EXTRACT_VIDEO_KEYFRAMES_PY, videoPath, String(maxFrames), String(maxDim), String(quality)],
      { encoding: "utf8", windowsHide: true, timeout: 30_000, maxBuffer: 24 * 1024 * 1024 }
    );
    const rawOut = (proc.stdout || "").trim();
    const jsonStart = rawOut.indexOf("{");
    if (proc.status !== 0 || jsonStart < 0) {
      return {
        ok: false,
        path: videoPath,
        frames: [],
        error: (proc.stderr || rawOut || "Failed to extract video keyframes").trim().slice(0, 400),
      };
    }
    const parsed = JSON.parse(rawOut.slice(jsonStart)) as {
      ok?: boolean;
      durationSec?: number;
      fps?: number;
      frameCount?: number;
      width?: number;
      height?: number;
      frames?: VideoKeyframe[];
      error?: string | null;
    };
    return {
      ok: Boolean(parsed.ok),
      path: videoPath,
      durationSec: parsed.durationSec,
      fps: parsed.fps,
      frameCount: parsed.frameCount,
      width: parsed.width,
      height: parsed.height,
      frames: Array.isArray(parsed.frames) ? parsed.frames : [],
      ...(parsed.error ? { error: parsed.error } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      path: videoPath,
      frames: [],
      error: err instanceof Error ? err.message : "Failed to inspect video",
    };
  }
}
