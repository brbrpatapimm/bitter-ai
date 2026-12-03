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

  const escaped = filePath.replace(/'/g, "''");
  const psScript = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead('${escaped}')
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
    { encoding: "utf8", windowsHide: true, timeout: 10_000, maxBuffer: 4 * 1024 * 1024 }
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

export function extractDocumentFromBuffer(
  fileName: string,
  buf: Buffer
): string {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === ".pdf") {
    return extractPdfTextFromBuffer(buf);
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
