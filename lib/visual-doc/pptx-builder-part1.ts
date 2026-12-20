import "server-only";

export const BUILD_PPTX_PART1_PY = `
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
        if top_counts[0] / len(letters) >= 0.58:
            return True
        if len(top_counts) >= 2 and (top_counts[0] + top_counts[1]) / len(letters) >= 0.88 and len(letters) >= 6:
            return True
    if re.search(r"(.)\\1{3,}", s.lower()):
        return True
    return False

def clean_ocr_text(raw: str) -> str:
    s = (raw or "").strip()
    if not s:
        return s
    s = s.replace("ß", "B")
    if s.startswith("(") and ")" not in s and len(s) <= 16 and ("," in s or not " " in s):
        s = s[1:].lstrip()
    if s.startswith("|") and not s.endswith("|"):
        s = s[1:].lstrip()
    s = re.sub(r"\\s+[•·▪]\\s*$", "", s)
    s = re.sub(r"\\b([A-Za-z]{2,})\\s+([a-z])\\s+([a-z])\\b", r"\\1\\2\\3", s)
    if s == s.upper() and sum(1 for c in s if c.isalpha()) >= 8:
        s = re.sub(r"\\b([A-Z])\\s+([A-Z]{2,})\\b", r"\\1\\2", s)
        s = re.sub(r"\\b([A-Z]{3,})\\s+([A-Z])(?=\\b|[.,!?])", r"\\1\\2", s)
        s = re.sub(r"\\b(MEN|MER|MEM|BER|PER|TER|PEN|PEM|SY|PR|TR|KR)\\s+([A-Z]{3,})\\b", r"\\1\\2", s)
    if re.match(r"^\\d\\s+\\d$", s):
        s = s.replace(" ", "")
    return s.strip()

def map_pdf_font_name(raw_font: str, est_pt: float, is_numeric: bool = False) -> str:
    if is_numeric:
        return "Segoe UI"
    rf = (raw_font or "").lower()
    if rf:
        if "+" in rf:
            rf = rf.split("+", 1)[1]
        if any(k in rf for k in ("mono", "consola", "courier", "jetbrains", "fira code", "code")):
            return "Consolas"
        if any(k in rf for k in ("playfair", "merriweather", "lora", "garamond", "palatino", "baskerville", "crimson", "libre", "cinzel", "serif", "cambria", "georgia", "times")):
            return "Palatino Linotype"
        if any(k in rf for k in ("inter", "jakarta", "poppins", "montserrat", "roboto", "lato", "open sans", "dm sans", "manrope", "helvetica", "arial", "calibri", "segoe", "sans")):
            return "Segoe UI"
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
    diff = np.linalg.norm(roi - bg_rgb, axis=2)
    fg_mask = diff > 22.0
    if np.count_nonzero(fg_mask) < max(8, int(roi.shape[0] * roi.shape[1] * 0.02)):
        p80 = float(np.percentile(diff, 80))
        fg_mask = diff > max(14.0, p80 * 0.55)
    fg_pixels = roi[fg_mask]
    if len(fg_pixels) > 4:
        fg_dists = diff[fg_mask]
        strong = fg_pixels[fg_dists >= np.percentile(fg_dists, 55)]
        med_fg = np.median(strong if len(strong) > 0 else fg_pixels, axis=0)
        fg_rgb = (int(med_fg[0]), int(med_fg[1]), int(med_fg[2]))
    else:
        bg_lum = 0.299 * bg_rgb[0] + 0.587 * bg_rgb[1] + 0.114 * bg_rgb[2]
        fg_rgb = (245, 245, 245) if bg_lum < 128 else (30, 28, 30)
    local_u8 = (fg_mask.astype(np.uint8)) * 255
    if HAS_CV2:
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
        local_u8 = cv2.dilate(local_u8, kernel, iterations=1)
    else:
        local_u8 = np.array(Image.fromarray(local_u8).filter(ImageFilter.MaxFilter(7)))
    ring_std = float(np.std(ring)) if ring_pixels else 99.0
    if ring_std < 11.0:
        fill_col = bg_rgb.astype(np.uint8)
        sub = img_rgb[y0:y1, x0:x1]
        sub[local_u8 > 0] = fill_col
    else:
        mask[y0:y1, x0:x1] = np.maximum(mask[y0:y1, x0:x1], local_u8)
    stroke_density = float(np.count_nonzero(fg_mask)) / float(max(1, roi.shape[0] * roi.shape[1]))
    return fg_rgb, (stroke_density > 0.38)
`;
