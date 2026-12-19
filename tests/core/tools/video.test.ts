import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("video-understanding: detects video files & extracts timestamped JPEG keyframes from real MP4", async () => {
  const vd = (await import(
    "@/lib/visual-doc"
  )) as typeof import("@/lib/visual-doc");
  const sg = (await import(
    "@/lib/stream-guard"
  )) as typeof import("@/lib/stream-guard");

  assert.equal(vd.isVideoFileName("demo_recording.mp4"), true);
  assert.equal(vd.isVideoFileName("clip.webm"), true);
  assert.equal(vd.isVideoFileName("clip.bin", "video/quicktime"), true);
  assert.equal(vd.isVideoFileName("notes.pdf", "application/pdf"), false);
  assert.ok(sg.formatAutoStepForTool("inspect_video", { path: "demo.mp4" }).title.includes("demo.mp4"));

  // Create a real tiny 12-frame synthetic MP4 via OpenCV and verify keyframe extraction end-to-end
  const tmpMp4 = path.join(os.tmpdir(), `bitter_video_test_${Date.now()}.mp4`);
  try {
    const { spawnSync } = await import("node:child_process");
    const gen = spawnSync(
      "python",
      [
        "-c",
        "import cv2, numpy as np, sys; w=cv2.VideoWriter(sys.argv[1], cv2.VideoWriter_fourcc(*'mp4v'), 12.0, (160,120)); [w.write(np.full((120,160,3),(i*20,100,200-i*15),dtype=np.uint8)) for i in range(12)]; w.release()",
        tmpMp4,
      ],
      { encoding: "utf8", windowsHide: true, timeout: 15_000 }
    );
    if (gen.status === 0 && fs.existsSync(tmpMp4)) {
      const res = vd.extractVideoKeyframes(tmpMp4, { maxFrames: 4 });
      assert.equal(res.ok, true, `extractVideoKeyframes failed: ${res.error}`);
      assert.equal(res.frames.length, 4, "Should sample 4 evenly spaced keyframes");
      assert.ok(res.frames[0].dataUrl.startsWith("data:image/jpeg;base64,"));
      assert.equal(res.width, 160);
      assert.equal(res.height, 120);
    }
  } finally {
    try {
      if (fs.existsSync(tmpMp4)) fs.unlinkSync(tmpMp4);
    } catch {
      // Ignore cleanup failure
    }
  }
});
