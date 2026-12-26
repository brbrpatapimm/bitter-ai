"use client";

export function triggerTextDownload(filename: string, content: string, mime = "text/plain;charset=utf-8") {
  const safeName = (filename.split(/[\\/]/).pop() || "download.txt").replace(/[\r\n"\\]/g, "_");
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = safeName;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function triggerUrlDownload(url: string, filename: string) {
  const safeName = (filename.split(/[\\/]/).pop() || "download").replace(/[\r\n"\\]/g, "_");
  const a = document.createElement("a");
  a.href = url;
  a.download = safeName;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
}
