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
