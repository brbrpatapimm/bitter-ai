"use client";

import * as React from "react";
import { toast } from "sonner";
import type { ChatAttachment } from "@/lib/types";

async function compressImageToDataUrl(file: File): Promise<string> {
  const rawUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Failed to read image"));
    reader.readAsDataURL(file);
  });

  if (file.size <= 900_000) return rawUrl;

  return await new Promise<string>((resolve) => {
    const img = new window.Image();
    img.onload = () => {
      const maxDim = 1600;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(rawUrl);
        return;
      }
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL("image/jpeg", 0.85));
    };
    img.onerror = () => resolve(rawUrl);
    img.src = rawUrl;
  });
}

async function fileToChatAttachment(file: File): Promise<ChatAttachment> {
  const id = `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const isImage = file.type.startsWith("image/");

  if (isImage) {
    const dataUrl = await compressImageToDataUrl(file);
    return {
      id,
      name: file.name || "pasted-image.png",
      mimeType: file.type || "image/png",
      size: file.size,
      kind: "image",
      dataUrl,
    };
  }

  let textContent: string | undefined;
  const isLikelyText =
    file.type.startsWith("text/") ||
    file.type === "application/json" ||
    file.type === "application/xml" ||
    file.type === "application/javascript" ||
    /\.(txt|md|json|csv|ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|c|cpp|h|hpp|cs|rb|php|html|htm|css|scss|less|xml|yaml|yml|toml|ini|env|sql|sh|bash|ps1|bat|log|svg|gitignore)$/i.test(
      file.name
    );

  if (isLikelyText && file.size <= 500_000) {
    try {
      const raw = await file.text();
      textContent = raw.length > 120_000 ? raw.slice(0, 120_000) + "\n... (truncated)" : raw;
    } catch {
      textContent = undefined;
    }
  }

  const isOfficeOrPdf = /\.(pdf|docx|xlsx|pptx)$/i.test(file.name);
  const isVideoFile =
    file.type.startsWith("video/") || /\.(mp4|mov|webm|mkv|avi|m4v)$/i.test(file.name);
  let dataUrl: string | undefined;
  const maxBinaryBytes = isVideoFile ? 24_000_000 : 15_000_000;
  if (!textContent && (isOfficeOrPdf || isVideoFile) && file.size <= maxBinaryBytes) {
    try {
      dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("Failed to read binary attachment"));
        reader.readAsDataURL(file);
      });
    } catch {
      dataUrl = undefined;
    }
  }

  return {
    id,
    name: file.name,
    mimeType: file.type || "application/octet-stream",
    size: file.size,
    kind: "file",
    dataUrl,
    textContent,
  };
}

export function useChatAttachments() {
  const [attachments, setAttachments] = React.useState<ChatAttachment[]>([]);
  const [isDraggingOver, setIsDraggingOver] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

  const handleAddFiles = React.useCallback(async (fileList: File[]) => {
    if (fileList.length === 0) return;
    const maxTotal = 6;
    const availableSlots = Math.max(0, maxTotal - attachments.length);
    if (availableSlots === 0) {
      toast.error("Maximum 6 attachments per message");
      return;
    }

    const picked = fileList.slice(0, availableSlots);
    const nextItems: ChatAttachment[] = [];
    for (const file of picked) {
      if (file.size > 15 * 1024 * 1024) {
        toast.error(`${file.name} is too large (max 15 MB)`);
        continue;
      }
      try {
        nextItems.push(await fileToChatAttachment(file));
      } catch {
        toast.error(`Failed to read ${file.name}`);
      }
    }

    if (nextItems.length > 0) {
      setAttachments((prev) => [...prev, ...nextItems].slice(0, maxTotal));
    }
  }, [attachments.length]);

  const handleRemoveAttachment = React.useCallback((id: string) => {
    setAttachments((prev) => prev.filter((item) => item.id !== id));
  }, []);

  return { attachments, setAttachments, isDraggingOver, setIsDraggingOver, fileInputRef, handleAddFiles, handleRemoveAttachment };
}
