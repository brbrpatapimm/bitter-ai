import "server-only";

export const BUILD_PPTX_PART2_PY = `
def group_lines_into_blocks(enriched_lines, w_px, h_px):
    if not enriched_lines:
        return []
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
            if max(ln["h"], last["h"]) / max(1.0, min(ln["h"], last["h"])) > 1.38:
                continue
            c1, c2 = ln["rgb"], last["rgb"]
            color_dist = math.sqrt((c1[0]-c2[0])**2 + (c1[1]-c2[1])**2 + (c1[2]-c2[2])**2)
            if color_dist > 55:
                continue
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
            blocks.append({"lines": [ln], "x0": ln["x"], "y0": ln["y"], "x1": ln["x"] + ln["w"], "y1": ln["y"] + ln["h"]})

    out_blocks = []
    for blk in blocks:
        lns = blk["lines"]
        bw = blk["x1"] - blk["x0"]
        bh = blk["y1"] - blk["y0"]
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
        est_pt = (avg_line_h / max(1.0, h_px)) * (slide_h_in * 72.0) * 0.70
        if lns[0].get("size_pt"):
            est_pt = float(lns[0]["size_pt"])
        est_pt = max(8.5, min(52.0, round(est_pt, 1)))
        longest_chars = max((len(l["text"]) for l in lns), default=1)
        if longest_chars >= 2 and bw > 0:
            box_w_pt = (bw / max(1.0, w_px)) * (slide_w_in * 72.0)
            adv_ratio = 0.56 if est_pt >= 23.0 else 0.50
            max_fit_pt = (box_w_pt * 1.10) / max(1.0, longest_chars * adv_ratio)
            if max_fit_pt < est_pt and max_fit_pt >= 8.5:
                est_pt = round(max(8.5, max_fit_pt), 1)
        font_name = map_pdf_font_name(lns[0].get("pdf_font", ""), est_pt, is_numeric=all_numeric)
        if all_numeric and len(lns) == 1:
            align = "center"
        line_entries = []
        for idx_l, l in enumerate(lns):
            is_lead_heading = (
                idx_l == 0 and len(lns) >= 2
                and (l["text"].endswith(".") or l["text"].endswith(":"))
                and len(l["text"]) <= 44 and l["h"] >= avg_line_h * 0.98
            )
            line_bold = False if all_numeric else (bool(l.get("bold")) or est_pt >= 24.0 or is_lead_heading)
            line_entries.append({"text": l["text"], "bold": line_bold, "italic": bool(l.get("italic", False)), "rgb": l["rgb"]})
        out_blocks.append({"lines": line_entries, "x": blk["x0"], "y": blk["y0"], "w": bw, "h": bh, "pt": est_pt, "font": font_name, "align": align, "is_numeric": all_numeric})
    return out_blocks

total_boxes = 0
ocr_pages = 0
text_pages = 0

for pmeta in pages:
    pnum, w_px, h_px = pmeta["page"], pmeta["width_px"], pmeta["height_px"]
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
        if len(txt) <= 2 and not re.match(r"^(?:\\d+\\.?|[a-zA-Z]{2})$", txt):
            continue
        if pmeta["mode"] == "windows_ocr" and float(ln.get("h", 0)) < h_px * 0.011:
            continue
        if is_corner_watermark(ln, w_px, h_px):
            x0, y0 = max(0, int(ln["x"]) - 40), max(0, int(ln["y"]) - 8)
            x1, y1 = min(w_px, int(ln["x"] + ln["w"]) + 12), min(h_px, int(ln["y"] + ln["h"]) + 12)
            mask[y0:y1, x0:x1] = 255
            continue
        sampled_rgb, bold_guess = sample_colors_and_mask(img_rgb, mask, ln, w_px, h_px)
        rgb = ln.get("rgb") or list(sampled_rgb)
        enriched.append({
            "text": txt, "x": float(ln["x"]), "y": float(ln["y"]), "w": float(ln["w"]), "h": float(ln["h"]),
            "rgb": rgb, "size_pt": ln.get("size_pt"), "pdf_font": ln.get("pdf_font", ""),
            "italic": bool(ln.get("italic", False)), "bold": ln.get("bold", bold_guess),
        })

    clean_path = os.path.join(pages_dir, f"clean_{pnum:03d}.jpg")
    if np.any(mask > 0):
        if HAS_CV2:
            img_bgr = cv2.cvtColor(img_rgb, cv2.COLOR_RGB2BGR)
            inpainted_bgr = cv2.inpaint(img_bgr, mask, 6, cv2.INPAINT_TELEA)
            clean_rgb = cv2.cvtColor(inpainted_bgr, cv2.COLOR_BGR2RGB)
        else:
            clean_rgb = img_rgb.copy()
        Image.fromarray(clean_rgb).save(clean_path, format="JPEG", quality=92, subsampling=0)
    else:
        img_pil.save(clean_path, format="JPEG", quality=92, subsampling=0)

    slide = prs.slides.add_slide(blank_layout)
    slide.shapes.add_picture(clean_path, Inches(0), Inches(0), width=Inches(slide_w_in), height=Inches(slide_h_in))

    for blk in group_lines_into_blocks(enriched, w_px, h_px):
        pad_x, pad_y = max(6.0, w_px * 0.008), max(2.0, h_px * 0.004)
        is_num_blk = bool(blk.get("is_numeric"))
        if is_num_blk and len(blk["lines"]) == 1:
            cx = blk["x"] + blk["w"] / 2.0
            bw = max(blk["w"] * 1.8 + pad_x * 4.0, w_px * 0.065)
            bx = max(0.0, min(w_px - bw, cx - bw / 2.0))
        else:
            bx = max(0.0, blk["x"] - pad_x)
            bw = min(w_px - bx, blk["w"] * 1.10 + pad_x * 3.0)
        by = max(0.0, blk["y"] - pad_y)
        bh = min(h_px - by, blk["h"] * 1.12 + pad_y * 2.5)

        tb = slide.shapes.add_textbox(
            Inches((bx / w_px) * slide_w_in), Inches((by / h_px) * slide_h_in),
            Inches(max(0.75 if is_num_blk else 0.55, (bw / w_px) * slide_w_in)),
            Inches(max(0.28, (bh / h_px) * slide_h_in)),
        )
        tf = tb.text_frame
        tf.word_wrap = not (is_num_blk and len(blk["lines"]) == 1)
        tf.margin_left, tf.margin_right, tf.margin_top, tf.margin_bottom = Inches(0.02), Inches(0.02), Inches(0.01), Inches(0.01)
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
    "ok": True, "slidesCount": len(pages), "editableTextBoxes": total_boxes,
    "ocrPages": ocr_pages, "textPages": text_pages, "fileSizeBytes": os.path.getsize(out_pptx),
}))
`;
