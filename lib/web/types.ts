import "server-only";

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  source: string;
}

export type VaneSearchSource =
  | "all"
  | "web"
  | "academic"
  | "discussions"
  | "code"
  | "news"
  | "social";

export interface ExtractedHtmlStructuredData {
  metadata: Record<string, string>;
  structuredData: Array<Record<string, unknown>>;
  headings: string[];
  tables: string[];
}

export interface ReverseImageMatch {
  title: string;
  url: string;
  domain: string;
  sourceEngine: "google_lens" | "tineye";
  snippet?: string;
  thumbnail?: string;
  crawlDate?: string;
}

export interface ReverseImageSearchInput {
  imageUrl?: string;
  localImagePath?: string;
  imageDataUrl?: string;
  maxResults?: number;
}

export interface ReverseImageSearchResult {
  ok: boolean;
  enginesUsed: Array<"google_lens" | "tineye">;
  matches: ReverseImageMatch[];
  knowledgeSummary?: string;
  needsApiKey?: boolean;
  message?: string;
  error?: string;
}

export const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

export const INDONESIAN_QUERY_HINT_RE =
  /\b(yang|dan|tentang|dari|untuk|cari|nama|orang|berita|kasus|indonesia|terbaru|siapa|dimana|bagaimana|profil|biodata)\b/i;
