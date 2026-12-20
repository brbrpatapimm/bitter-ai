import "server-only";

export const RENDER_PDF_PAGES_PY = `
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

export const ENHANCE_OCR_PAGES_PY = `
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
