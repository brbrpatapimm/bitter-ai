import "server-only";

import { buildPageExtractScript } from "./page-extract-script";
import { listCdpPageTabs, pickBestTab } from "./pool";
import { CdpSession } from "./session";
import { DEFAULT_CDP_PORT, type CdpActionResult } from "./types";

export async function cdpExtractPageContent(
  options?: {
    tabMatch?: string;
    selector?: string;
    mode?: "auto" | "article" | "tables" | "items" | "forms" | "links";
  },
  port = DEFAULT_CDP_PORT
): Promise<CdpActionResult> {
  const tabs = await listCdpPageTabs(port, true);
  const tab = pickBestTab(tabs, options?.tabMatch);
  if (!tab?.webSocketDebuggerUrl) {
    return {
      ok: false,
      method: "cdp_extract_page",
      error: "No matching open browser tab found on CDP port 9222.",
    };
  }

  const mode = options?.mode || "auto";
  const customSelector = (options?.selector || "").trim();
  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);

  try {
    const extracted = await session.evalJson<{
      url: string;
      title: string;
      pageType: string;
      metadata: Record<string, string>;
      jsonLd: unknown[];
      headings: string[];
      tables: string[];
      items: Array<{ title: string; meta?: string; price?: string; href?: string }>;
      formFields: Array<{
        label: string;
        type: string;
        value?: string;
        required?: boolean;
        options?: string[];
      }>;
      mainText: string;
      links: Array<{ text: string; href: string }>;
    }>(buildPageExtractScript(mode, customSelector));

    if (!extracted) {
      return {
        ok: false,
        method: "cdp_extract_page",
        error: "Failed to extract page content from browser tab.",
      };
    }

    return {
      ok: true,
      method: "cdp_extract_page",
      url: extracted.url,
      title: extracted.title,
      detail: `Extracted ${extracted.pageType} content from "${extracted.title}" (${extracted.tables.length} tables, ${extracted.items.length} items, ${extracted.formFields.length} form fields, ${extracted.mainText.length} chars text).`,
      data: extracted,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_extract_page",
      error: err instanceof Error ? err.message : "Live page extraction failed",
    };
  }
}
