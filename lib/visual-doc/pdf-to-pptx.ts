import "server-only";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readJsonFileSync } from "@/lib/local-fs/json-file";
import { hasSuspiciousOcrOutput, mergeDualPassOcrLines, runWindowsBatchOcrWithBoxes } from "./ocr";
import { BUILD_PPTX_PART1_PY } from "./pptx-builder-part1";
import { BUILD_PPTX_PART2_PY } from "./pptx-builder-part2";
import { ENHANCE_OCR_PAGES_PY, RENDER_PDF_PAGES_PY } from "./pptx-scripts";
import type { RawOcrLine, VisualPdfToPptxResult } from "./types";

function runDualPassOcrForPages(
  pages: Array<{ page: number; mode: string }>,
  pagesDir: string,
  tmpDir: string
): Record<string, RawOcrLine[]> {
  const ocrObj: Record<string, RawOcrLine[]> = {};
  if (!pages.some((p) => p.mode === "windows_ocr")) return ocrObj;

  const boxMap = runWindowsBatchOcrWithBoxes(pagesDir);
  const suspiciousPages: number[] = [];
  for (const p of pages) {
    if (p.mode !== "windows_ocr") continue;
    const lines = boxMap.get(p.page) ?? [];
    ocrObj[String(p.page)] = lines;
    if (hasSuspiciousOcrOutput(lines)) suspiciousPages.push(p.page);
  }

  if (suspiciousPages.length === 0) return ocrObj;

  const enhancedDir = path.join(tmpDir, "enhanced");
  fs.mkdirSync(enhancedDir, { recursive: true });
  const enhProc = spawnSync(
    "python",
    ["-c", ENHANCE_OCR_PAGES_PY, pagesDir, enhancedDir, suspiciousPages.join(",")],
    { encoding: "utf8", windowsHide: true, timeout: 45_000, maxBuffer: 4 * 1024 * 1024 }
  );
  if (enhProc.status === 0) {
    const enhMap = runWindowsBatchOcrWithBoxes(enhancedDir);
    for (const pnum of suspiciousPages) {
      const enhancedLines = enhMap.get(pnum) ?? [];
      if (enhancedLines.length > 0) {
        ocrObj[String(pnum)] = mergeDualPassOcrLines(ocrObj[String(pnum)] ?? [], enhancedLines);
      }
    }
  }
  return ocrObj;
}

function parsePptxBuildResult(
  r2: { status: number | null; stdout?: string; stderr?: string },
  inputPdfPath: string,
  outputPptxPath: string,
  startedAt: number
): VisualPdfToPptxResult {
  const rawOut = (r2.stdout || "").trim();
  const jsonStart = rawOut.indexOf("{");
  if (r2.status !== 0 || jsonStart < 0) {
    return {
      ok: false,
      inputPdf: inputPdfPath,
      error: (r2.stderr || rawOut || "Failed to build visual-preserving editable PPTX").trim().slice(0, 400),
    };
  }
  const summary = JSON.parse(rawOut.slice(jsonStart)) as {
    ok?: boolean;
    slidesCount?: number;
    editableTextBoxes?: number;
    ocrPages?: number;
    textPages?: number;
    fileSizeBytes?: number;
    error?: string;
  };
  return {
    ok: Boolean(summary.ok),
    inputPdf: inputPdfPath,
    outputPptx: outputPptxPath,
    slidesCount: summary.slidesCount,
    editableTextBoxes: summary.editableTextBoxes,
    ocrPages: summary.ocrPages,
    textPages: summary.textPages,
    fileSizeBytes: summary.fileSizeBytes,
    durationMs: Date.now() - startedAt,
    ...(summary.error ? { error: summary.error } : {}),
  };
}

export function convertPdfToVisualEditablePptx(
  inputPdfPath: string,
  outputPptxPath: string,
  options: { maxPages?: number; dpi?: number; cleanCornerWatermark?: boolean } = {}
): VisualPdfToPptxResult {
  const startedAt = Date.now();
  const maxPages = Math.min(Math.max(options.maxPages ?? 30, 1), 60);
  const dpi = Math.min(Math.max(options.dpi ?? 240, 150), 300);
  const cleanCornerWatermark = options.cleanCornerWatermark !== false;

  if (!inputPdfPath || !fs.existsSync(inputPdfPath)) {
    return { ok: false, inputPdf: inputPdfPath, error: `Input PDF not found: ${inputPdfPath}` };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-vpptx-"));
  const pagesDir = path.join(tmpDir, "pages");
  fs.mkdirSync(pagesDir, { recursive: true });
  const ocrJsonPath = path.join(tmpDir, "ocr_boxes.json");
  const metaJsonPath = path.join(tmpDir, "meta.json");

  try {
    const r1 = spawnSync(
      "python",
      ["-c", RENDER_PDF_PAGES_PY, inputPdfPath, pagesDir, metaJsonPath, String(maxPages), String(dpi)],
      { encoding: "utf8", windowsHide: true, timeout: 60_000, maxBuffer: 8 * 1024 * 1024 }
    );
    if (r1.status !== 0 || !fs.existsSync(metaJsonPath)) {
      return {
        ok: false,
        inputPdf: inputPdfPath,
        error: (r1.stderr || r1.stdout || "Failed to render PDF pages with PyMuPDF").trim().slice(0, 400),
      };
    }

    const metaData = readJsonFileSync<{ pages?: Array<{ page: number; mode: string }> }>(metaJsonPath);
    const ocrObj = runDualPassOcrForPages(metaData.pages ?? [], pagesDir, tmpDir);
    fs.writeFileSync(ocrJsonPath, JSON.stringify(ocrObj), "utf8");

    const buildPptxPy = `${BUILD_PPTX_PART1_PY}\n${BUILD_PPTX_PART2_PY}`;
    const r2 = spawnSync(
      "python",
      ["-c", buildPptxPy, pagesDir, metaJsonPath, ocrJsonPath, outputPptxPath, cleanCornerWatermark ? "1" : "0"],
      { encoding: "utf8", windowsHide: true, timeout: 120_000, maxBuffer: 8 * 1024 * 1024 }
    );
    return parsePptxBuildResult(r2, inputPdfPath, outputPptxPath, startedAt);
  } catch (err) {
    return {
      ok: false,
      inputPdf: inputPdfPath,
      error: err instanceof Error ? err.message : "Visual PDF-to-PPTX conversion failed",
    };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
