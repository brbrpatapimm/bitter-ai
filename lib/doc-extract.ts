import "server-only";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

/**
 * Extracts readable text from PDF buffers using built-in zlib (FlateDecode streams + BT/ET text operators).
 */
export function extractPdfTextFromBuffer(buf: Buffer): string {
  const chunks: string[] = [];

  const extractOperators = (content: string) => {
    // Match TJ arrays: [(Hello) -20 (World)] TJ
    for (const m of content.matchAll(/\[([\s\S]*?)\]\s*TJ/g)) {
      const inner = m[1];
      const parts: string[] = [];
      for (const s of inner.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g)) {
        parts.push(
          s[1]
            .replace(/\\n/g, "\n")
            .replace(/\\r/g, "")
            .replace(/\\t/g, "\t")
            .replace(/\\\(/g, "(")
            .replace(/\\\)/g, ")")
            .replace(/\\\\/g, "\\")
        );
      }
      const joined = parts.join("").trim();
      if (joined) chunks.push(joined);
    }

    // Match Tj strings: (Hello World) Tj
    for (const m of content.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g)) {
      const text = m[1]
        .replace(/\\n/g, "\n")
        .replace(/\\r/g, "")
        .replace(/\\t/g, "\t")
        .replace(/\\\(/g, "(")
        .replace(/\\\)/g, ")")
        .replace(/\\\\/g, "\\")
        .trim();
      if (text) chunks.push(text);
    }
  };

  // Walk stream ... endstream blocks and decompress FlateDecode streams
  const rawLatin1 = buf.toString("latin1");
  let idx = 0;
  while (idx < rawLatin1.length) {
    const streamPos = rawLatin1.indexOf("stream", idx);
    if (streamPos < 0) break;
    let start = streamPos + 6;
    if (rawLatin1[start] === "\r" && rawLatin1[start + 1] === "\n") start += 2;
    else if (rawLatin1[start] === "\n" || rawLatin1[start] === "\r") start += 1;

    const endPos = rawLatin1.indexOf("endstream", start);
    if (endPos < 0) break;

    const slice = buf.subarray(start, endPos);
    let decodedText = "";
    try {
      decodedText = zlib.inflateSync(slice).toString("latin1");
    } catch {
      try {
        decodedText = zlib.inflateRawSync(slice).toString("latin1");
      } catch {
        decodedText = slice.toString("latin1");
      }
    }

    if (decodedText.includes("Tj") || decodedText.includes("TJ")) {
      extractOperators(decodedText);
    }
    idx = endPos + 9;
  }

  // Fallback for uncompressed PDFs
  if (chunks.length === 0) {
    extractOperators(rawLatin1);
  }

  return chunks
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extracts text from Office OpenXML files (.docx, .xlsx, .pptx) on Windows via .NET ZipFile (zero npm deps).
 */
export function extractOfficeTextFromFile(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (![".docx", ".xlsx", ".pptx"].includes(ext)) return "";

  if (process.platform !== "win32") return "";

  // Pass dynamic filePath via environment variable to avoid PowerShell 5.1 quote/curly-apostrophe breakout
  const psScript = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead($env:BITTER_OFFICE_PATH)
try {
  $entries = $zip.Entries | Where-Object {
    $_.FullName -match '^word/document\\.xml$|^xl/sharedStrings\\.xml$|^xl/worksheets/sheet\\d+\\.xml$|^ppt/slides/slide\\d+\\.xml$'
  }
  foreach ($e in $entries) {
    $sr = New-Object System.IO.StreamReader($e.Open(), [System.Text.Encoding]::UTF8)
    Write-Output ("--- " + $e.FullName + " ---")
    Write-Output $sr.ReadToEnd()
    $sr.Dispose()
  }
} finally {
  $zip.Dispose()
}
`;

  const proc = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", psScript],
    {
      encoding: "utf8",
      windowsHide: true,
      timeout: 10_000,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, BITTER_OFFICE_PATH: filePath },
    }
  );

  const xml = proc.stdout || "";
  if (!xml.trim()) return "";

  // Convert paragraph/row tags to newlines and strip XML tags
  return decodeXmlEntities(
    xml
      .replace(/<\/(?:w:p|a:p|row|si)>/gi, "\n")
      .replace(/<\/(?:w:tc|c)>/gi, "\t")
      .replace(/<[^>]+>/g, "")
  )
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Runs Windows built-in WinRT OCR (`Windows.Media.Ocr.OcrEngine`) across a directory of
 * rendered page PNGs (`page_001.png`, `page_002.png`, ...) in a single fast PowerShell batch.
 * Zero external downloads or pip installs required; preserves line breaks via `$res.Lines`.
 */
export function runWindowsBatchOcrOnDir(pngDir: string, timeoutMs = 45_000): Map<number, string> {
  const results = new Map<number, string>();
  if (process.platform !== "win32" || !fs.existsSync(pngDir)) return results;

  // Pass pngDir via environment variable so curly apostrophes or special chars in temp paths never break PS 5.1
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
$files = Get-ChildItem -LiteralPath $env:BITTER_OCR_DIR -Filter 'page_*.png' | Sort-Object Name
foreach ($f in $files) {
  $sf = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($f.FullName)) ([Windows.Storage.StorageFile])
  $stream = Await ($sf.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  try {
    $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $ocr = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    Write-Output ('===BITTER_OCR_FILE:' + $f.Name + '===')
    foreach ($line in $ocr.Lines) {
      Write-Output $line.Text
    }
  } finally {
    $stream.Dispose()
  }
}
`;

  const encodedCmd = Buffer.from(psScript, "utf16le").toString("base64");
  const proc = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encodedCmd],
    {
      encoding: "utf8",
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, BITTER_OCR_DIR: pngDir },
    }
  );
  const stdout = proc.stdout || "";
  if (!stdout.trim()) return results;

  const markerRe = /===BITTER_OCR_FILE:page_(\d+)\.png===/g;
  const matches = [...stdout.matchAll(markerRe)];
  for (let i = 0; i < matches.length; i++) {
    const pageNum = Number.parseInt(matches[i][1], 10);
    const start = (matches[i].index ?? 0) + matches[i][0].length;
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? stdout.length) : stdout.length;
    const pageText = stdout.slice(start, end).trim();
    if (Number.isFinite(pageNum) && pageText) {
      results.set(pageNum, pageText);
    }
  }
  return results;
}

/**
 * Extracts per-page text from a PDF using PyMuPDF (`pymupdf`/`fitz`) or `pypdfium2`,
 * and automatically falls back to Windows Native WinRT OCR (`Windows.Media.Ocr`) for
 * scanned/image-only pages — zero heavy ML/OCR pip installs required.
 */
export function extractPdfWithLocalOcr(pdfPath: string, maxPages = 30): string {
  if (!pdfPath || !fs.existsSync(pdfPath)) return "";
  const tmpPngDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-pdf-ocr-"));
  const pyScript = `
import json, os, sys
pdf_path, out_dir, max_pages = sys.argv[1], sys.argv[2], int(sys.argv[3])
pages = []
rendered = []
used = None
try:
    try:
        import pymupdf as fitz
    except Exception:
        import fitz
    used = "pymupdf"
    doc = fitz.open(pdf_path)
    total = min(len(doc), max_pages)
    for idx in range(total):
        page = doc[idx]
        txt = (page.get_text("text") or "").strip()
        if len(txt) >= 25:
            pages.append({"page": idx + 1, "mode": "text", "text": txt})
        else:
            pix = page.get_pixmap(dpi=150)
            png_path = os.path.join(out_dir, f"page_{idx + 1:03d}.png")
            pix.save(png_path)
            rendered.append(idx + 1)
            pages.append({"page": idx + 1, "mode": "ocr", "text": ""})
except Exception:
    try:
        import pypdfium2 as pdfium
        used = "pypdfium2"
        pdf = pdfium.PdfDocument(pdf_path)
        total = min(len(pdf), max_pages)
        for idx in range(total):
            page = pdf[idx]
            tp = page.get_textpage()
            txt = (tp.get_text_range() or "").strip()
            if len(txt) >= 25:
                pages.append({"page": idx + 1, "mode": "text", "text": txt})
            else:
                bm = page.render(scale=2.0)
                pil = bm.to_pil()
                png_path = os.path.join(out_dir, f"page_{idx + 1:03d}.png")
                pil.save(png_path)
                rendered.append(idx + 1)
                pages.append({"page": idx + 1, "mode": "ocr", "text": ""})
    except Exception:
        pass
print(json.dumps({"engine": used, "pages": pages, "rendered": rendered}, ensure_ascii=False))
`;

  try {
    const pyProc = spawnSync("python", ["-c", pyScript, pdfPath, tmpPngDir, String(maxPages)], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    const rawOut = (pyProc.stdout || "").trim();
    if (!rawOut) return "";
    const jsonStart = rawOut.indexOf("{");
    if (jsonStart < 0) return "";
    const parsed = JSON.parse(rawOut.slice(jsonStart)) as {
      pages?: Array<{ page: number; mode: "text" | "ocr"; text: string }>;
      rendered?: number[];
    };
    const pages = parsed.pages ?? [];
    if (pages.length === 0) return "";

    const ocrMap =
      (parsed.rendered?.length ?? 0) > 0 ? runWindowsBatchOcrOnDir(tmpPngDir) : new Map<number, string>();

    const formatted: string[] = [];
    for (const p of pages) {
      const content = p.mode === "text" ? p.text : ocrMap.get(p.page) || "";
      if (content) {
        formatted.push(`--- Page ${p.page} (${p.mode === "ocr" ? "Windows OCR" : "PDF text"}) ---\n${content}`);
      }
    }
    return formatted.join("\n\n").trim();
  } catch {
    return "";
  } finally {
    try {
      fs.rmSync(tmpPngDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup failure
    }
  }
}

import { getBitterDataDir } from "@/lib/mcp-store";

/**
 * Persists an uploaded chat attachment buffer to `~/.bitter-ai/attachments/` so
 * local coding/conversion tools can read it directly via its exact `saved_path`.
 */
export function saveAttachmentToLocalCache(fileName: string, buf: Buffer): string {
  try {
    const dir = path.join(getBitterDataDir(), "attachments");
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const base = path.basename(fileName || "attachment.bin").replace(/[^a-zA-Z0-9._ -]/g, "_");
    const target = path.join(dir, `${Date.now()}_${base || "attachment.bin"}`);
    fs.writeFileSync(target, buf);
    return target;
  } catch {
    return "";
  }
}

export function extractDocumentFromBuffer(
  fileName: string,
  buf: Buffer
): string {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === ".pdf") {
    const fastText = extractPdfTextFromBuffer(buf);
    if (fastText.length >= 120) {
      return fastText;
    }
    // Scanned or CID-font PDF: automatically run PyMuPDF/pypdfium2 + Windows Native OCR
    const tmpPdf = path.join(
      os.tmpdir(),
      `bitter_pdf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.pdf`
    );
    try {
      fs.writeFileSync(tmpPdf, buf);
      const richText = extractPdfWithLocalOcr(tmpPdf);
      return richText || fastText;
    } finally {
      try {
        fs.unlinkSync(tmpPdf);
      } catch {
        // Ignore cleanup failure
      }
    }
  }
  if ([".docx", ".xlsx", ".pptx"].includes(ext)) {
    const tmpFile = path.join(
      os.tmpdir(),
      `bitter_doc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}${ext}`
    );
    try {
      fs.writeFileSync(tmpFile, buf);
      return extractOfficeTextFromFile(tmpFile);
    } finally {
      try {
        fs.unlinkSync(tmpFile);
      } catch {
        // Ignore cleanup failure
      }
    }
  }
  return "";
}
