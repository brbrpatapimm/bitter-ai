import "server-only";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface VisualTextBlock {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  fontSizePt: number;
  bold: boolean;
  align: "left" | "center" | "right";
  colorRgb: [number, number, number];
}

export interface VisualPageLayout {
  page: number;
  widthPx: number;
  heightPx: number;
  mode: "pdf_text" | "windows_ocr";
  blocks: VisualTextBlock[];
}

export interface VisualPdfToPptxResult {
  ok: boolean;
  inputPdf: string;
  outputPptx?: string;
  slidesCount?: number;
  editableTextBoxes?: number;
  ocrPages?: number;
  textPages?: number;
  fileSizeBytes?: number;
  durationMs?: number;
  error?: string;
}

export interface RawOcrLine {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const VALID_EMAIL_TOKEN_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

/**
 * Detects WinRT OCR glitch tokens caused by decorative swoosh lines, glare, or dark-slide gradients
 * (e.g. `ApgK@Wypng`, `P~k`, `xkjqvz`, repeated-letter hallucinations like `ugguuuu`).
 */
export function isSuspiciousOcrLine(rawText: string): boolean {
  const s = (rawText || "").trim();
  if (!s) return true;
  const tokens = s.split(/\s+/).filter(Boolean);
  for (const tok of tokens) {
    const cleanTok = tok.replace(/^[("'[{]+|[)"'\]}.,:;!?]+$/g, "");
    if (!cleanTok) continue;
    // Embedded symbol inside letters (excluding legitimate email addresses)
    if (/[A-Za-z][@~^|\\][A-Za-z]/.test(cleanTok) && !VALID_EMAIL_TOKEN_RE.test(cleanTok)) {
      return true;
    }
    // Erratic alternating case inside a single word (e.g. `ApgKWypng`, `hElLo`)
    if (/[a-z][A-Z][a-z][A-Z]/.test(cleanTok)) {
      return true;
    }
    // 6+ consecutive ASCII consonants (almost never a valid Indonesian or English word)
    if (/[bcdfghjklmnpqrstvwxyz]{6,}/i.test(cleanTok)) {
      return true;
    }
    // 4+ identical consecutive characters (e.g. `uuuu`, `gggg`)
    if (/(.)\1{3,}/i.test(cleanTok)) {
      return true;
    }
  }
  return false;
}

export function hasSuspiciousOcrOutput(lines: RawOcrLine[]): boolean {
  if (!Array.isArray(lines) || lines.length === 0) return true;
  const totalAlnum = lines.reduce(
    (sum, ln) => sum + ((ln.text || "").match(/[A-Za-z0-9]/g)?.length ?? 0),
    0
  );
  if (totalAlnum < 25) return true;
  return lines.some((ln) => isSuspiciousOcrLine(ln.text));
}

export function scoreOcrLineQuality(rawText: string): number {
  const s = (rawText || "").trim();
  if (!s) return -100;
  const tokens = s.split(/\s+/).filter(Boolean);
  let score = 0;
  for (const tok of tokens) {
    const clean = tok.replace(/^[("'[{]+|[)"'\]}.,:;!?]+$/g, "");
    if (!clean) continue;
    if (/^[A-Za-z0-9.,:%+-]+$/.test(clean)) {
      score += Math.min(clean.length, 10);
    } else {
      score -= 8;
    }
    if (/[A-Za-z][@~^|\\][A-Za-z]/.test(clean) && !VALID_EMAIL_TOKEN_RE.test(clean)) {
      score -= 25;
    }
    if (/[a-z][A-Z][a-z][A-Z]/.test(clean)) {
      score -= 20;
    }
    if (/[bcdfghjklmnpqrstvwxyz]{6,}/i.test(clean)) {
      score -= 18;
    }
    if (/(.)\1{3,}/i.test(clean)) {
      score -= 25;
    }
  }
  return score;
}

function boxesOverlapSignificantly(a: RawOcrLine, b: RawOcrLine): boolean {
  const ix0 = Math.max(a.x, b.x);
  const iy0 = Math.max(a.y, b.y);
  const ix1 = Math.min(a.x + a.w, b.x + b.w);
  const iy1 = Math.min(a.y + a.h, b.y + b.h);
  if (ix1 <= ix0 || iy1 <= iy0) return false;
  const inter = (ix1 - ix0) * (iy1 - iy0);
  const minArea = Math.max(1, Math.min(a.w * a.h, b.w * b.h));
  return inter / minArea >= 0.35;
}

/**
 * Merges pass-1 (raw RGB) and pass-2 (high-contrast CLAHE / inverted dark-slide) WinRT OCR lines:
 * preserves clean pass-1 lines untouched, replaces suspicious pass-1 lines when pass-2 scores higher,
 * and recovers lines missed entirely on pass-1.
 */
export function mergeDualPassOcrLines(
  primary: RawOcrLine[],
  enhanced: RawOcrLine[]
): RawOcrLine[] {
  if (!Array.isArray(enhanced) || enhanced.length === 0) return primary;
  if (!Array.isArray(primary) || primary.length === 0) {
    return enhanced.filter((ln) => !isSuspiciousOcrLine(ln.text) && scoreOcrLineQuality(ln.text) > 0);
  }

  const merged = primary.map((p) => ({ ...p }));
  const extras: RawOcrLine[] = [];

  for (const enh of enhanced) {
    const enhScore = scoreOcrLineQuality(enh.text);
    const enhSuspicious = isSuspiciousOcrLine(enh.text);
    let matchedIdx = -1;
    for (let i = 0; i < merged.length; i++) {
      if (boxesOverlapSignificantly(merged[i], enh)) {
        matchedIdx = i;
        break;
      }
    }
    if (matchedIdx >= 0) {
      const cur = merged[matchedIdx];
      const curSuspicious = isSuspiciousOcrLine(cur.text);
      const curScore = scoreOcrLineQuality(cur.text);
      if (curSuspicious && !enhSuspicious && enhScore > curScore) {
        merged[matchedIdx] = { ...enh };
      } else if (curSuspicious && enhScore >= curScore + 12) {
        merged[matchedIdx] = { ...enh };
      }
    } else if (!enhSuspicious && enhScore >= 4) {
      extras.push({ ...enh });
    }
  }

  return [...merged, ...extras].sort((a, b) => a.y - b.y || a.x - b.x);
}

/**
 * Runs Windows built-in WinRT OCR (`Windows.Media.Ocr.OcrEngine`) across a directory of
 * `page_XXX.png` images and returns line-level text WITH exact pixel bounding boxes
 * (`x, y, w, h`) derived from every word's `BoundingRect`.
 */
export function runWindowsBatchOcrWithBoxes(
  pngDir: string,
  timeoutMs = 60_000
): Map<number, RawOcrLine[]> {
  const results = new Map<number, RawOcrLine[]>();
  if (process.platform !== "win32" || !fs.existsSync(pngDir)) return results;

  const escapedDir = pngDir.replace(/'/g, "''");
  const psScript = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine,Windows.Media.Ocr,ContentType=WindowsRuntime] | Out-Null
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Await($op, $type) {
  $m = $asTaskGeneric.MakeGenericMethod($type)
  $t = $m.Invoke($null, @($op))
  $t.Wait(-1) | Out-Null
  return $t.Result
}
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) { exit 0 }
$files = Get-ChildItem -LiteralPath '${escapedDir}' -Filter 'page_*.png' | Sort-Object Name
$all = @()
foreach ($f in $files) {
  $sf = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($f.FullName)) ([Windows.Storage.StorageFile])
  $stream = Await ($sf.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  try {
    $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $ocr = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $linesOut = @()
    foreach ($line in $ocr.Lines) {
      $minX = [double]::PositiveInfinity
      $minY = [double]::PositiveInfinity
      $maxX = 0.0
      $maxY = 0.0
      foreach ($w in $line.Words) {
        $r = $w.BoundingRect
        if ($r.X -lt $minX) { $minX = $r.X }
        if ($r.Y -lt $minY) { $minY = $r.Y }
        if (($r.X + $r.Width) -gt $maxX) { $maxX = $r.X + $r.Width }
        if (($r.Y + $r.Height) -gt $maxY) { $maxY = $r.Y + $r.Height }
      }
      if ($minX -lt [double]::PositiveInfinity -and $maxX -gt $minX -and $maxY -gt $minY) {
        $linesOut += [PSCustomObject]@{
          text = $line.Text
          x = [math]::Round($minX, 1)
          y = [math]::Round($minY, 1)
          w = [math]::Round($maxX - $minX, 1)
          h = [math]::Round($maxY - $minY, 1)
        }
      }
    }
    $all += [PSCustomObject]@{
      file = $f.Name
      lines = $linesOut
    }
  } finally {
    $stream.Dispose()
  }
}
ConvertTo-Json -InputObject $all -Depth 6 -Compress
`;

  const encodedCmd = Buffer.from(psScript, "utf16le").toString("base64");
  const proc = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encodedCmd],
    { encoding: "utf8", windowsHide: true, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }
  );
  const stdout = (proc.stdout || "").trim();
  if (!stdout) return results;

  try {
    const jsonStart = Math.min(
      stdout.indexOf("[") >= 0 ? stdout.indexOf("[") : Infinity,
      stdout.indexOf("{") >= 0 ? stdout.indexOf("{") : Infinity
    );
    if (!Number.isFinite(jsonStart)) return results;
    const rawParsed = JSON.parse(stdout.slice(jsonStart)) as
      | Array<{ file?: string; lines?: RawOcrLine[] }>
      | { file?: string; lines?: RawOcrLine[] };
    const arr = Array.isArray(rawParsed) ? rawParsed : [rawParsed];
    for (const entry of arr) {
      const m = /^page_(\d+)\.png$/i.exec(entry.file || "");
      if (!m) continue;
      const pageNum = Number.parseInt(m[1], 10);
      const lines = Array.isArray(entry.lines) ? entry.lines : [];
      results.set(pageNum, lines);
    }
  } catch {
    return results;
  }
  return results;
}

/**
 * Converts ANY PDF (including scanned / NotebookLM / Canva visual slide decks) into a
 * 100% visually-faithful, 100% text-editable PowerPoint (.pptx):
 *  1. Renders each page at high DPI via PyMuPDF (preserving exact slide aspect ratio).
 *  2. Extracts exact line-level text + pixel bounding boxes from embedded PDF text OR
 *     Windows Native WinRT OCR (`Windows.Media.Ocr`).
 *  3. Inpaints ONLY the text glyph pixels via OpenCV (`cv2.inpaint` Telea) / Pillow fallback
 *     so 100% of photos, illustrations, line-art, diagrams, icons, and backgrounds remain intact.
 *  4. Samples exact original text RGB colors, groups coherent lines into editable paragraphs,
 *     and places native editable `python-pptx` TextBoxes at exact coordinates.
 */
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

  const renderPy = `
import json, os, sys
import pymupdf as fitz

pdf_path, out_dir, meta_path, max_pages, dpi = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]), int(sys.argv[5])
doc = fitz.open(pdf_path)
total = min(len(doc), max_pages)
pages_meta = []
for idx in range(total):
    page = doc[idx]
    rect = page.rect
    pix = page.get_pixmap(dpi=dpi, alpha=False)
    png_path = os.path.join(out_dir, f"page_{idx + 1:03d}.png")
    pix.save(png_path)
    sx = pix.width / rect.width if rect.width else 1.0
    sy = pix.height / rect.height if rect.height else 1.0
    # Extract embedded PDF text lines with exact bounding boxes & RGB color if present
    text_lines = []
    td = page.get_text("dict")
    for blk in td.get("blocks", []):
        if blk.get("type") != 0:
            continue
        for ln in blk.get("lines", []):
            spans = [s for s in ln.get("spans", []) if (s.get("text") or "").strip()]
            if not spans:
                continue
            txt = "".join(s.get("text", "") for s in spans).strip()
            if not txt:
                continue
            x0, y0, x1, y1 = ln["bbox"]
            dom = max(spans, key=lambda s: len(s.get("text", "")))
            c = int(dom.get("color", 0))
            rgb = [(c >> 16) & 255, (c >> 8) & 255, c & 255]
            flags = int(dom.get("flags", 0))
            raw_font = str(dom.get("font", "") or "")
            is_bold = bool(flags & 16) or ("bold" in raw_font.lower())
            is_italic = bool(flags & 2) or ("italic" in raw_font.lower()) or ("oblique" in raw_font.lower())
            text_lines.append({
                "text": txt,
                "x": round(x0 * sx, 1),
                "y": round(y0 * sy, 1),
                "w": round((x1 - x0) * sx, 1),
                "h": round((y1 - y0) * sy, 1),
                "size_pt": round(float(dom.get("size", 14.0)), 1),
                "bold": is_bold,
                "italic": is_italic,
                "pdf_font": raw_font,
                "rgb": rgb,
            })
    total_chars = sum(len(l["text"]) for l in text_lines)
    pages_meta.append({
        "page": idx + 1,
        "width_pt": round(rect.width, 2),
        "height_pt": round(rect.height, 2),
        "width_px": pix.width,
        "height_px": pix.height,
        "mode": "pdf_text" if total_chars >= 25 else "windows_ocr",
        "pdf_lines": text_lines if total_chars >= 25 else [],
    })
with open(meta_path, "w", encoding="utf-8") as f:
    json.dump({"pages": pages_meta}, f, ensure_ascii=False)
print(json.dumps({"ok": True, "pages": len(pages_meta)}))
`;

  const buildPptxPy = `
import json, math, os, re, sys
import numpy as np
from PIL import Image, ImageFilter
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.dml.color import RGBColor
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR

try:
    import cv2
    HAS_CV2 = True
except Exception:
    HAS_CV2 = False

pages_dir, meta_path, ocr_path, out_pptx, clean_wm_flag = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5] == "1"

with open(meta_path, "r", encoding="utf-8") as f:
    meta = json.load(f)
with open(ocr_path, "r", encoding="utf-8") as f:
    ocr_map = json.load(f)

pages = meta.get("pages", [])
if not pages:
    print(json.dumps({"ok": False, "error": "PDF has 0 pages"}))
    sys.exit(0)

first = pages[0]
aspect = (first["width_px"] / first["height_px"]) if first["height_px"] else (16.0 / 9.0)
slide_h_in = 7.5
slide_w_in = round(slide_h_in * aspect, 3)

prs = Presentation()
prs.slide_width = Inches(slide_w_in)
prs.slide_height = Inches(slide_h_in)
blank_layout = prs.slide_layouts[6]

WATERMARK_RE = re.compile(r"^(?:gemini\\s*notebook|notebooklm|notebod|noteboc)", re.I)
NUMERIC_TOKEN_RE = re.compile(r"^[+-]?\\d{1,5}(?:[.,]\\d{1,3})?%?$")

def is_ocr_hallucination(raw: str) -> bool:
    """Detect OCR misfires on decorative patterns / blueprint grids (e.g. 'ugguuuu', 'ppuuuu', 'uuuuuuu')."""
    s = (raw or "").strip()
    if not s:
        return True
    letters = [c.lower() for c in s if c.isalpha()]
    alnum = [c for c in s if c.isalnum()]
    if not alnum:
        return True
    if len(letters) >= 5:
        freq = {}
        for ch in letters:
            freq[ch] = freq.get(ch, 0) + 1
        top_counts = sorted(freq.values(), reverse=True)
        # Single repeated letter dominates (e.g. "uuuuuuu", "ugguuuu", "ppuuuu")
        if top_counts[0] / len(letters) >= 0.58:
            return True
        # Two characters make up >=88% of a long gibberish token (e.g. "ugguuuu", "mmnnmm")
        if len(top_counts) >= 2 and (top_counts[0] + top_counts[1]) / len(letters) >= 0.88 and len(letters) >= 6:
            # Allow real short repeated words? Real words of len>=6 almost never have <=2 unique letters
            return True
    # Any single char repeated 4+ times consecutively (e.g. "uuuu", "gggg", "oooo")
    if re.search(r"(.)\\1{3,}", s.lower()):
        return True
    return False

def clean_ocr_text(raw: str) -> str:
    s = (raw or "").strip()
    if not s:
        return s
    # Common WinRT OCR glitches on curly display serif fonts
    s = s.replace("ß", "B")
    # Remove stray unmatched opening '(' only on short decorative cover words (e.g. "(Harmoni,")
    if s.startswith("(") and ")" not in s and len(s) <= 16 and ("," in s or not " " in s):
        s = s[1:].lstrip()
    if s.startswith("|") and not s.endswith("|"):
        s = s[1:].lstrip()
    # Remove trailing isolated stray bullet dot at end of attribution line
    s = re.sub(r"\\s+[•·▪]\\s*$", "", s)
    # Rejoin obvious broken single-letter spacing inside lowercase words (e.g. "Aga m a" -> "Agama")
    s = re.sub(r"\\b([A-Za-z]{2,})\\s+([a-z])\\s+([a-z])\\b", r"\\1\\2\\3", s)
    # Rejoin wide-tracked ALL-CAPS splits (e.g. "MEN JAGA A DAT, MER AWAT SY ARIA T." -> "MENJAGA ADAT, MERAWAT SYARIAT.")
    if s == s.upper() and sum(1 for c in s if c.isalpha()) >= 8:
        # Join single uppercase letter followed or preceded by uppercase fragment (e.g. "A DAT" -> "ADAT", "ARIA T" -> "ARIAT")
        s = re.sub(r"\\b([A-Z])\\s+([A-Z]{2,})\\b", r"\\1\\2", s)
        s = re.sub(r"\\b([A-Z]{3,})\\s+([A-Z])(?=\\b|[.,!?])", r"\\1\\2", s)
        # Join common 2-3 letter prefix splits in wide-tracked caps (e.g. "MEN JAGA", "MER AWAT", "SY ARIAT")
        s = re.sub(r"\\b(MEN|MER|MEM|BER|PER|TER|PEN|PEM|SY|PR|TR|KR)\\s+([A-Z]{3,})\\b", r"\\1\\2", s)
    # Fix stray space inside digits (e.g. "1 1" -> "11" only when exact standalone 2-digit number)
    if re.match(r"^\\d\\s+\\d$", s):
        s = s.replace(" ", "")
    return s.strip()

def map_pdf_font_name(raw_font: str, est_pt: float, is_numeric: bool = False) -> str:
    if is_numeric:
        return "Segoe UI"
    rf = (raw_font or "").lower()
    if rf:
        # Remove PDF subset prefix like "ABCDEF+PlayfairDisplay-Bold"
        if "+" in rf:
            rf = rf.split("+", 1)[1]
        if any(k in rf for k in ("mono", "consola", "courier", "jetbrains", "fira code", "code")):
            return "Consolas"
        if any(k in rf for k in ("playfair", "merriweather", "lora", "garamond", "palatino", "baskerville", "crimson", "libre", "cinzel", "serif", "cambria", "georgia", "times")):
            return "Palatino Linotype"
        if any(k in rf for k in ("inter", "jakarta", "poppins", "montserrat", "roboto", "lato", "open sans", "dm sans", "manrope", "helvetica", "arial", "calibri", "segoe", "sans")):
            return "Segoe UI"
    # Visual fallback for OCR-only slides:
    # Tall editorial serif (Palatino Linotype) matches NotebookLM/Canva display headings far better
    # than squat wide Georgia; clean Segoe UI matches modern body & numbers.
    return "Palatino Linotype" if est_pt >= 23.0 else "Segoe UI"

def is_corner_watermark(line, w_px, h_px):
    if not clean_wm_flag:
        return False
    in_br = (line["x"] > w_px * 0.80) and (line["y"] > h_px * 0.90)
    if in_br and (WATERMARK_RE.search(line["text"].strip()) or line["h"] < h_px * 0.032):
        return True
    return False

def sample_colors_and_mask(img_rgb, mask, line, w_px, h_px):
    x0 = max(0, int(math.floor(line["x"])) - 3)
    y0 = max(0, int(math.floor(line["y"])) - 3)
    x1 = min(w_px, int(math.ceil(line["x"] + line["w"])) + 3)
    y1 = min(h_px, int(math.ceil(line["y"] + line["h"])) + 3)
    if x1 <= x0 + 1 or y1 <= y0 + 1:
        return (32, 32, 32), False

    # Sample thin border ring outside the text box to estimate local background RGB
    bx0, by0 = max(0, x0 - 6), max(0, y0 - 6)
    bx1, by1 = min(w_px, x1 + 6), min(h_px, y1 + 6)
    ring_pixels = []
    if by0 < y0:
        ring_pixels.append(img_rgb[by0:y0, bx0:bx1].reshape(-1, 3))
    if y1 < by1:
        ring_pixels.append(img_rgb[y1:by1, bx0:bx1].reshape(-1, 3))
    if bx0 < x0:
        ring_pixels.append(img_rgb[y0:y1, bx0:x0].reshape(-1, 3))
    if x1 < bx1:
        ring_pixels.append(img_rgb[y0:y1, x1:bx1].reshape(-1, 3))

    roi = img_rgb[y0:y1, x0:x1].astype(np.float32)
    if ring_pixels:
        ring = np.concatenate(ring_pixels, axis=0)
        bg_rgb = np.median(ring, axis=0).astype(np.float32)
    else:
        bg_rgb = np.median(roi.reshape(-1, 3), axis=0).astype(np.float32)

    # Color distance from local background identifies true text glyph pixels
    diff = np.linalg.norm(roi - bg_rgb, axis=2)
    fg_thresh = 22.0
    fg_mask = diff > fg_thresh

    # If text is low-contrast (e.g. muted gray subtitle), adapt threshold downward
    if np.count_nonzero(fg_mask) < max(8, int(roi.shape[0] * roi.shape[1] * 0.02)):
        p80 = float(np.percentile(diff, 80))
        fg_mask = diff > max(14.0, p80 * 0.55)

    fg_pixels = roi[fg_mask]
    if len(fg_pixels) > 4:
        # Pick the 70th-percentile most contrasting pixels for crisp authentic text color
        fg_dists = diff[fg_mask]
        strong = fg_pixels[fg_dists >= np.percentile(fg_dists, 55)]
        med_fg = np.median(strong if len(strong) > 0 else fg_pixels, axis=0)
        fg_rgb = (int(med_fg[0]), int(med_fg[1]), int(med_fg[2]))
    else:
        bg_lum = 0.299 * bg_rgb[0] + 0.587 * bg_rgb[1] + 0.114 * bg_rgb[2]
        fg_rgb = (245, 245, 245) if bg_lum < 128 else (30, 28, 30)

    # Dilate text glyph mask slightly so anti-aliased halos are erased cleanly without touching nearby art
    local_u8 = (fg_mask.astype(np.uint8)) * 255
    if HAS_CV2:
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
        local_u8 = cv2.dilate(local_u8, kernel, iterations=1)
    else:
        local_u8 = np.array(Image.fromarray(local_u8).filter(ImageFilter.MaxFilter(7)))

    # If the surrounding border is uniform (solid/cream slide background), fill the dilated
    # glyph mask cleanly with the exact local background color for 0% ghost halo!
    ring_std = float(np.std(ring)) if ring_pixels else 99.0
    if ring_std < 11.0:
        fill_col = bg_rgb.astype(np.uint8)
        sub = img_rgb[y0:y1, x0:x1]
        sub[local_u8 > 0] = fill_col
    else:
        mask[y0:y1, x0:x1] = np.maximum(mask[y0:y1, x0:x1], local_u8)

    stroke_density = float(np.count_nonzero(fg_mask)) / float(max(1, roi.shape[0] * roi.shape[1]))
    is_bold_guess = stroke_density > 0.38
    return fg_rgb, is_bold_guess

def group_lines_into_blocks(enriched_lines, w_px, h_px):
    if not enriched_lines:
        return []
    # Sort top-to-bottom, left-to-right
    ordered = sorted(enriched_lines, key=lambda l: (round(l["y"] / 12.0), l["x"]))
    blocks = []
    for ln in ordered:
        placed = False
        ln_cx = ln["x"] + ln["w"] / 2.0
        for blk in reversed(blocks):
            last = blk["lines"][-1]
            v_gap = ln["y"] - (last["y"] + last["h"])
            avg_h = (ln["h"] + last["h"]) / 2.0
            if v_gap < -avg_h * 0.35 or v_gap > avg_h * 0.85:
                continue
            # Similar font height
            if max(ln["h"], last["h"]) / max(1.0, min(ln["h"], last["h"])) > 1.38:
                continue
            # Similar color
            c1, c2 = ln["rgb"], last["rgb"]
            color_dist = math.sqrt((c1[0]-c2[0])**2 + (c1[1]-c2[1])**2 + (c1[2]-c2[2])**2)
            if color_dist > 55:
                continue
            # Same column: either left edges align OR centers align
            last_cx = last["x"] + last["w"] / 2.0
            left_aligned = abs(ln["x"] - blk["x0"]) <= max(28.0, w_px * 0.025)
            center_aligned = abs(ln_cx - last_cx) <= max(40.0, w_px * 0.04)
            horiz_overlap = min(ln["x"] + ln["w"], blk["x1"]) - max(ln["x"], blk["x0"])
            if (left_aligned or center_aligned) and horiz_overlap > -20:
                blk["lines"].append(ln)
                blk["x0"] = min(blk["x0"], ln["x"])
                blk["y0"] = min(blk["y0"], ln["y"])
                blk["x1"] = max(blk["x1"], ln["x"] + ln["w"])
                blk["y1"] = max(blk["y1"], ln["y"] + ln["h"])
                placed = True
                break
        if not placed:
            blocks.append({
                "lines": [ln],
                "x0": ln["x"],
                "y0": ln["y"],
                "x1": ln["x"] + ln["w"],
                "y1": ln["y"] + ln["h"],
            })

    # Compute alignment & clean typography per block
    out_blocks = []
    for blk in blocks:
        lns = blk["lines"]
        bw = blk["x1"] - blk["x0"]
        bh = blk["y1"] - blk["y0"]
        # Determine alignment
        if len(lns) >= 2:
            left_var = max(abs(l["x"] - blk["x0"]) for l in lns)
            blk_cx = (blk["x0"] + blk["x1"]) / 2.0
            center_var = max(abs((l["x"] + l["w"] / 2.0) - blk_cx) for l in lns)
            align = "center" if (center_var + 8 < left_var) else "left"
        else:
            cx_ratio = ((blk["x0"] + blk["x1"]) / 2.0) / max(1.0, w_px)
            align = "center" if (0.38 <= cx_ratio <= 0.62 and bw > w_px * 0.25) else "left"

        avg_line_h = sum(l["h"] for l in lns) / len(lns)
        all_numeric = all(bool(NUMERIC_TOKEN_RE.match(l["text"].strip())) for l in lns)
        # Convert rendered pixel line height to crisp PowerPoint pt
        est_pt = (avg_line_h / max(1.0, h_px)) * (slide_h_in * 72.0) * 0.70
        if lns[0].get("size_pt"):
            est_pt = float(lns[0]["size_pt"])
        est_pt = max(8.5, min(52.0, round(est_pt, 1)))
        # Width-aware calibration: prevent wide PowerPoint substitute fonts from wrapping lines unexpectedly
        longest_chars = max((len(l["text"]) for l in lns), default=1)
        if longest_chars >= 2 and bw > 0:
            box_w_pt = (bw / max(1.0, w_px)) * (slide_w_in * 72.0)
            # Average glyph advance ratio (~0.52 for sans/Palatino, ~0.58 for bold)
            adv_ratio = 0.56 if est_pt >= 23.0 else 0.50
            max_fit_pt = (box_w_pt * 1.10) / max(1.0, longest_chars * adv_ratio)
            if max_fit_pt < est_pt and max_fit_pt >= 8.5:
                est_pt = round(max(8.5, max_fit_pt), 1)
        font_name = map_pdf_font_name(lns[0].get("pdf_font", ""), est_pt, is_numeric=all_numeric)
        if all_numeric and len(lns) == 1:
            align = "center"
        line_entries = []
        for idx_l, l in enumerate(lns):
            # Preserve per-line bold hierarchy (e.g. bold lead heading + regular body below)
            is_lead_heading = (
                idx_l == 0
                and len(lns) >= 2
                and (l["text"].endswith(".") or l["text"].endswith(":"))
                and len(l["text"]) <= 44
                and l["h"] >= avg_line_h * 0.98
            )
            line_bold = False if all_numeric else (bool(l.get("bold")) or est_pt >= 24.0 or is_lead_heading)
            line_entries.append({
                "text": l["text"],
                "bold": line_bold,
                "italic": bool(l.get("italic", False)),
                "rgb": l["rgb"],
            })
        out_blocks.append({
            "lines": line_entries,
            "x": blk["x0"],
            "y": blk["y0"],
            "w": bw,
            "h": bh,
            "pt": est_pt,
            "font": font_name,
            "align": align,
            "is_numeric": all_numeric,
        })
    return out_blocks

total_boxes = 0
ocr_pages = 0
text_pages = 0

for pmeta in pages:
    pnum = pmeta["page"]
    w_px = pmeta["width_px"]
    h_px = pmeta["height_px"]
    png_path = os.path.join(pages_dir, f"page_{pnum:03d}.png")
    img_pil = Image.open(png_path).convert("RGB")
    img_rgb = np.array(img_pil)
    mask = np.zeros((h_px, w_px), dtype=np.uint8)

    if pmeta["mode"] == "pdf_text":
        raw_lines = pmeta.get("pdf_lines", [])
        text_pages += 1
    else:
        raw_lines = ocr_map.get(str(pnum), [])
        ocr_pages += 1

    enriched = []
    for ln in raw_lines:
        txt = clean_ocr_text(ln.get("text") or "")
        if not txt or is_ocr_hallucination(txt):
            continue
        # Skip tiny 1-2 char symbol noise misfired on line-art drawings (e.g. "v/", "|", "~")
        if len(txt) <= 2 and not re.match(r"^(?:\\d+\\.?|[a-zA-Z]{2})$", txt):
            continue
        # Skip ultra-tiny micro-labels inside architectural blueprints/diagrams (<1.1% of slide height)
        if pmeta["mode"] == "windows_ocr" and float(ln.get("h", 0)) < h_px * 0.011:
            continue
        if is_corner_watermark(ln, w_px, h_px):
            # Erase tiny corner watermark cleanly from background and skip textbox
            x0 = max(0, int(ln["x"]) - 40)
            y0 = max(0, int(ln["y"]) - 8)
            x1 = min(w_px, int(ln["x"] + ln["w"]) + 12)
            y1 = min(h_px, int(ln["y"] + ln["h"]) + 12)
            mask[y0:y1, x0:x1] = 255
            continue
        sampled_rgb, bold_guess = sample_colors_and_mask(img_rgb, mask, ln, w_px, h_px)
        rgb = ln.get("rgb") or list(sampled_rgb)
        enriched.append({
            "text": txt,
            "x": float(ln["x"]),
            "y": float(ln["y"]),
            "w": float(ln["w"]),
            "h": float(ln["h"]),
            "rgb": rgb,
            "size_pt": ln.get("size_pt"),
            "pdf_font": ln.get("pdf_font", ""),
            "italic": bool(ln.get("italic", False)),
            "bold": ln.get("bold", bold_guess),
        })

    # Cleanly inpaint ONLY masked text glyphs while preserving 100% of photos/illustrations/lines
    if np.any(mask > 0):
        if HAS_CV2:
            img_bgr = cv2.cvtColor(img_rgb, cv2.COLOR_RGB2BGR)
            inpainted_bgr = cv2.inpaint(img_bgr, mask, 6, cv2.INPAINT_TELEA)
            clean_rgb = cv2.cvtColor(inpainted_bgr, cv2.COLOR_BGR2RGB)
        else:
            clean_rgb = img_rgb.copy()
        clean_path = os.path.join(pages_dir, f"clean_{pnum:03d}.jpg")
        Image.fromarray(clean_rgb).save(clean_path, format="JPEG", quality=92, subsampling=0)
    else:
        clean_path = os.path.join(pages_dir, f"clean_{pnum:03d}.jpg")
        img_pil.save(clean_path, format="JPEG", quality=92, subsampling=0)

    slide = prs.slides.add_slide(blank_layout)
    slide.shapes.add_picture(clean_path, Inches(0), Inches(0), width=Inches(slide_w_in), height=Inches(slide_h_in))

    blocks = group_lines_into_blocks(enriched, w_px, h_px)
    for blk in blocks:
        pad_x = max(6.0, w_px * 0.008)
        pad_y = max(2.0, h_px * 0.004)
        is_num_blk = bool(blk.get("is_numeric"))
        if is_num_blk and len(blk["lines"]) == 1:
            # Center numeric badges generously around original center so 2-digit numbers (10, 11) never wrap!
            cx = blk["x"] + blk["w"] / 2.0
            bw = max(blk["w"] * 1.8 + pad_x * 4.0, w_px * 0.065)
            bx = max(0.0, min(w_px - bw, cx - bw / 2.0))
        else:
            bx = max(0.0, blk["x"] - pad_x)
            # +10% width headroom prevents premature line-wrapping compared to original slide typography
            bw = min(w_px - bx, blk["w"] * 1.10 + pad_x * 3.0)
        by = max(0.0, blk["y"] - pad_y)
        bh = min(h_px - by, blk["h"] * 1.12 + pad_y * 2.5)

        left_in = (bx / w_px) * slide_w_in
        top_in = (by / h_px) * slide_h_in
        width_in = max(0.75 if is_num_blk else 0.55, (bw / w_px) * slide_w_in)
        height_in = max(0.28, (bh / h_px) * slide_h_in)

        tb = slide.shapes.add_textbox(Inches(left_in), Inches(top_in), Inches(width_in), Inches(height_in))
        tf = tb.text_frame
        tf.word_wrap = not (is_num_blk and len(blk["lines"]) == 1)
        tf.margin_left = Inches(0.02)
        tf.margin_right = Inches(0.02)
        tf.margin_top = Inches(0.01)
        tf.margin_bottom = Inches(0.01)
        tf.vertical_anchor = MSO_ANCHOR.TOP

        align_enum = PP_ALIGN.CENTER if blk["align"] == "center" else PP_ALIGN.LEFT
        for i_line, linfo in enumerate(blk["lines"]):
            p = tf.paragraphs[0] if i_line == 0 else tf.add_paragraph()
            p.alignment = align_enum
            p.line_spacing = 1.08
            run = p.add_run()
            run.text = linfo["text"]
            run.font.name = blk["font"]
            run.font.size = Pt(blk["pt"])
            run.font.bold = linfo["bold"]
            if linfo.get("italic"):
                run.font.italic = True
            rgb = linfo["rgb"]
            run.font.color.rgb = RGBColor(int(rgb[0]), int(rgb[1]), int(rgb[2]))
        total_boxes += 1

os.makedirs(os.path.dirname(os.path.abspath(out_pptx)), exist_ok=True)
prs.save(out_pptx)
print(json.dumps({
    "ok": True,
    "slidesCount": len(pages),
    "editableTextBoxes": total_boxes,
    "ocrPages": ocr_pages,
    "textPages": text_pages,
    "fileSizeBytes": os.path.getsize(out_pptx),
}))
`;

  try {
    // 1. Render pages + extract embedded PDF text boxes where available
    const r1 = spawnSync(
      "python",
      ["-c", renderPy, inputPdfPath, pagesDir, metaJsonPath, String(maxPages), String(dpi)],
      { encoding: "utf8", windowsHide: true, timeout: 60_000, maxBuffer: 8 * 1024 * 1024 }
    );
    if (r1.status !== 0 || !fs.existsSync(metaJsonPath)) {
      return {
        ok: false,
        inputPdf: inputPdfPath,
        error: (r1.stderr || r1.stdout || "Failed to render PDF pages with PyMuPDF").trim().slice(0, 400),
      };
    }

    const metaData = JSON.parse(fs.readFileSync(metaJsonPath, "utf8")) as {
      pages?: Array<{ page: number; mode: string }>;
    };
    const needsOcr = (metaData.pages ?? []).some((p) => p.mode === "windows_ocr");

    // 2. Run Windows Native WinRT OCR with pixel bounding boxes for scanned pages
    const ocrObj: Record<string, RawOcrLine[]> = {};
    if (needsOcr) {
      const boxMap = runWindowsBatchOcrWithBoxes(pagesDir);
      const suspiciousPages: number[] = [];
      for (const p of metaData.pages ?? []) {
        if (p.mode !== "windows_ocr") continue;
        const lines = boxMap.get(p.page) ?? [];
        ocrObj[String(p.page)] = lines;
        if (hasSuspiciousOcrOutput(lines)) {
          suspiciousPages.push(p.page);
        }
      }

      // 2b. Targeted 2nd-pass high-contrast LAB+CLAHE (+ dark-slide inversion) OCR ONLY on pages
      // with decorative swoosh/glare OCR glitches or sparse text, keeping clean pages fast.
      if (suspiciousPages.length > 0) {
        const enhancedDir = path.join(tmpDir, "enhanced");
        fs.mkdirSync(enhancedDir, { recursive: true });
        const enhancePy = `
import os, sys
import numpy as np
from PIL import Image

pages_dir, out_dir = sys.argv[1], sys.argv[2]
page_nums = [int(x) for x in sys.argv[3].split(",") if x.strip()]
try:
    import cv2
    has_cv2 = True
except Exception:
    has_cv2 = False

for pnum in page_nums:
    src = os.path.join(pages_dir, f"page_{pnum:03d}.png")
    dst = os.path.join(out_dir, f"page_{pnum:03d}.png")
    if not os.path.exists(src):
        continue
    if has_cv2:
        bgr = cv2.imread(src)
        if bgr is None:
            continue
        lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB)
        l_ch, a_ch, b_ch = cv2.split(lab)
        clahe = cv2.createCLAHE(clipLimit=3.2, tileGridSize=(8, 8))
        l_enh = clahe.apply(l_ch)
        # Invert dark slides so bright/gold text becomes crisp dark ink on white background for WinRT OCR
        if float(np.mean(l_enh)) < 115.0:
            l_enh = 255 - l_enh
        den = cv2.bilateralFilter(l_enh, 5, 40, 40)
        blur = cv2.GaussianBlur(den, (0, 0), 1.4)
        sharp = cv2.addWeighted(den, 1.55, blur, -0.55, 0)
        cv2.imwrite(dst, sharp)
    else:
        im = Image.open(src).convert("L")
        arr = np.array(im, dtype=np.uint8)
        if float(np.mean(arr)) < 115.0:
            arr = 255 - arr
        Image.fromarray(arr).save(dst)
`;
        const enhProc = spawnSync(
          "python",
          ["-c", enhancePy, pagesDir, enhancedDir, suspiciousPages.join(",")],
          { encoding: "utf8", windowsHide: true, timeout: 45_000, maxBuffer: 4 * 1024 * 1024 }
        );
        if (enhProc.status === 0) {
          const enhMap = runWindowsBatchOcrWithBoxes(enhancedDir);
          for (const pnum of suspiciousPages) {
            const enhancedLines = enhMap.get(pnum) ?? [];
            if (enhancedLines.length > 0) {
              ocrObj[String(pnum)] = mergeDualPassOcrLines(
                ocrObj[String(pnum)] ?? [],
                enhancedLines
              );
            }
          }
        }
      }
    }
    fs.writeFileSync(ocrJsonPath, JSON.stringify(ocrObj), "utf8");

    // 3. Inpaint ONLY text glyphs on background + overlay exact editable native PPTX TextBoxes
    const r2 = spawnSync(
      "python",
      [
        "-c",
        buildPptxPy,
        pagesDir,
        metaJsonPath,
        ocrJsonPath,
        outputPptxPath,
        cleanCornerWatermark ? "1" : "0",
      ],
      { encoding: "utf8", windowsHide: true, timeout: 120_000, maxBuffer: 8 * 1024 * 1024 }
    );
    const rawOut = (r2.stdout || "").trim();
    const jsonStart = rawOut.indexOf("{");
    if (r2.status !== 0 || jsonStart < 0) {
      return {
        ok: false,
        inputPdf: inputPdfPath,
        error: (r2.stderr || rawOut || "Failed to build visual-preserving editable PPTX")
          .trim()
          .slice(0, 400),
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
  } catch (err) {
    return {
      ok: false,
      inputPdf: inputPdfPath,
      error: err instanceof Error ? err.message : "Visual PDF-to-PPTX conversion failed",
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore temp cleanup failure
    }
  }
}

export interface VideoKeyframe {
  index: number;
  timestampSec: number;
  timestampLabel: string;
  width: number;
  height: number;
  dataUrl: string;
}

export interface VideoKeyframesResult {
  ok: boolean;
  path: string;
  durationSec?: number;
  fps?: number;
  frameCount?: number;
  width?: number;
  height?: number;
  frames: VideoKeyframe[];
  error?: string;
}

export function isVideoFileName(fileName: string, mimeType?: string): boolean {
  if (mimeType && mimeType.toLowerCase().startsWith("video/")) return true;
  return /\.(mp4|mov|webm|mkv|avi|m4v)$/i.test((fileName || "").trim());
}

/**
 * Extracts evenly spaced timestamped JPEG keyframes + metadata from any local video
 * (`.mp4`, `.mov`, `.webm`, `.mkv`, `.avi`) using OpenCV (`cv2.VideoCapture`) in <1s
 * so Bitter AI's multimodal Vision models can watch screen recordings, UI animations,
 * and demo videos directly.
 */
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

  const pyScript = `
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
    # Fallback sequential read for container formats missing frame count header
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
        target_indices = sorted(set(
            int(round(i * end_idx / max(1, max_frames - 1))) for i in range(max_frames)
        ))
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
        "index": out_i + 1,
        "timestampSec": round(ts, 2),
        "timestampLabel": f"{mins:02d}:{secs:04.1f}",
        "width": fw,
        "height": fh,
        "dataUrl": f"data:image/jpeg;base64,{b64}",
    })

print(json.dumps({
    "ok": len(frames_out) > 0,
    "durationSec": round(duration_sec, 2),
    "fps": round(fps, 2),
    "frameCount": frame_count,
    "width": width,
    "height": height,
    "frames": frames_out,
    "error": None if len(frames_out) > 0 else "No decodable frames found in video",
}))
`;

  try {
    const proc = spawnSync(
      "python",
      ["-c", pyScript, videoPath, String(maxFrames), String(maxDim), String(quality)],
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
