import "server-only";

import { listCdpPageTabs, sleep } from "./pool";
import { CdpSession } from "./session";
import { DEFAULT_CDP_PORT, type CdpActionResult, type WaCandidate } from "./types";
import { isMatchingChatHeader, rankFuzzyContactMatches } from "./whatsapp-matching";
import {
  findWaSearchBox,
  readWaActiveHeaderName,
  readWaSidebarContacts,
  retryClickWaContactRow,
  waitForWaVerifiedComposer,
} from "./whatsapp-scripts";

async function searchAndSelectWaContact(
  session: CdpSession,
  cleanContact: string,
  preferDirectChats: boolean
): Promise<{ selected: WaCandidate | null; ambiguous: WaCandidate[] }> {
  const searchBox = await findWaSearchBox(session);
  if (searchBox) {
    await session.dispatchMouseClick(searchBox.x, searchBox.y, "left");
    await sleep(90);
    await session.dispatchKeyCombo("ctrl+a");
    await sleep(30);
    await session.dispatchKeyCombo("Backspace");
    await sleep(40);
    await session.send("Input.insertText", { text: cleanContact });
  }

  let finalRank: { selected: WaCandidate | null; ambiguous: WaCandidate[] } = {
    selected: null,
    ambiguous: [],
  };

  for (let i = 0; i < 14; i++) {
    await sleep(i === 0 ? 380 : 180);
    const candidates = await readWaSidebarContacts(session);
    const ranked = rankFuzzyContactMatches(cleanContact, candidates, preferDirectChats);
    if (ranked.selected || ranked.ambiguous.length >= 2) {
      finalRank = ranked;
      if (
        i < 2 &&
        ranked.selected &&
        ranked.selected.name.toLowerCase() !== cleanContact.toLowerCase()
      ) {
        continue;
      }
      break;
    }
  }

  if (!finalRank.selected && finalRank.ambiguous.length === 0 && searchBox) {
    await session.dispatchMouseClick(searchBox.x, searchBox.y, "left");
    await sleep(60);
    await session.dispatchKeyCombo("ctrl+a");
    await sleep(25);
    await session.dispatchKeyCombo("Backspace");
    await sleep(450);
    const recentCandidates = await readWaSidebarContacts(session);
    finalRank = rankFuzzyContactMatches(cleanContact, recentCandidates, preferDirectChats);
  }

  return finalRank;
}

async function resolveWaTargetComposer(
  session: CdpSession,
  cleanContact: string,
  waTab: { url: string; title: string }
): Promise<
  | { ok: true; matchedContact: WaCandidate; composer: { x: number; y: number; headerName: string } }
  | { ok: false; result: CdpActionResult }
> {
  const preferDirectChats = !/\b(grup|group)\b/i.test(cleanContact);
  const currentHeader = await readWaActiveHeaderName(session);
  if (currentHeader && isMatchingChatHeader(currentHeader, cleanContact)) {
    const quickComp = await waitForWaVerifiedComposer(session, cleanContact, 3);
    if (quickComp) {
      return {
        ok: true,
        matchedContact: { x: 0, y: 0, name: currentHeader, section: "chat" },
        composer: quickComp,
      };
    }
  }

  const finalRank = await searchAndSelectWaContact(session, cleanContact, preferDirectChats);
  if (finalRank.ambiguous.length >= 2) {
    const names = finalRank.ambiguous.map((c) => c.name);
    return {
      ok: false,
      result: {
        ok: false,
        method: "cdp_whatsapp_send",
        url: waTab.url,
        title: waTab.title,
        ambiguousContacts: names,
        detail: `Ditemukan ${names.length} kontak yang mendekati "${cleanContact}": ${names.join(", ")}.`,
        error: `Multiple contacts match "${cleanContact}" (${names.join(", ")}). Ask user which contact to message.`,
      },
    };
  }

  const matchedContact = finalRank.selected;
  if (!matchedContact) {
    return {
      ok: false,
      result: {
        ok: false,
        method: "cdp_whatsapp_send",
        url: waTab.url,
        title: waTab.title,
        error: `Kontak yang mendekati "${cleanContact}" tidak ditemukan di WhatsApp Web.`,
      },
    };
  }

  await session.dispatchMouseClick(matchedContact.x, matchedContact.y, "left");
  let composer = await waitForWaVerifiedComposer(session, matchedContact.name, 10);
  if (!composer) {
    const freshCoord = await retryClickWaContactRow(session, matchedContact.name);
    if (freshCoord) await session.dispatchMouseClick(freshCoord.x, freshCoord.y, "left");
    composer = await waitForWaVerifiedComposer(session, matchedContact.name, 10);
  }

  if (!composer || !isMatchingChatHeader(composer.headerName, matchedContact.name)) {
    const actualHdr = composer?.headerName || (await readWaActiveHeaderName(session)) || "unknown";
    return {
      ok: false,
      result: {
        ok: false,
        method: "cdp_whatsapp_send",
        url: waTab.url,
        title: waTab.title,
        error: `Safety abort: WhatsApp Web opened "${actualHdr}" instead of "${matchedContact.name}". Message was NOT sent.`,
      },
    };
  }

  return { ok: true, matchedContact, composer };
}

export async function cdpWhatsAppSend(
  contact: string,
  messageOrMessages: string | string[],
  port = DEFAULT_CDP_PORT
): Promise<CdpActionResult> {
  const cleanContact = contact.trim();
  const messagesList = (Array.isArray(messageOrMessages) ? messageOrMessages : [messageOrMessages])
    .map((m) => String(m ?? "").trim())
    .filter(Boolean)
    .slice(0, 15);
  if (!cleanContact || messagesList.length === 0) {
    return {
      ok: false,
      method: "cdp_whatsapp_send",
      error: "Both contact and message are required for whatsapp_send.",
    };
  }

  const tabs = await listCdpPageTabs(port, true);
  const waTab = tabs.find(
    (t) =>
      t.url.toLowerCase().includes("web.whatsapp.com") ||
      t.title.toLowerCase().includes("whatsapp")
  );
  if (!waTab?.webSocketDebuggerUrl) {
    return {
      ok: false,
      method: "cdp_whatsapp_send",
      error: "No open WhatsApp Web tab found in Brave/Chrome CDP. Open https://web.whatsapp.com first.",
    };
  }

  const session = await CdpSession.acquire(waTab.webSocketDebuggerUrl);
  try {
    const resolved = await resolveWaTargetComposer(session, cleanContact, waTab);
    if (!resolved.ok) return resolved.result;
    const { matchedContact, composer } = resolved;

    await session.dispatchMouseClick(composer.x, composer.y, "left");
    await sleep(70);

    for (const msg of messagesList) {
      await session.send("Input.insertText", { text: msg });
      await sleep(65);
      await session.dispatchKeyCombo("Enter");
      await sleep(220);
    }
    await sleep(220);

    const lastNeedle = messagesList[messagesList.length - 1].toLowerCase().slice(0, 60);
    const verifiedSent = await session.evalJson<boolean>(`(() => {
      const needle = ${JSON.stringify(lastNeedle)};
      const msgs = Array.from(document.querySelectorAll('#main .message-out, #main [data-testid="msg-container"]')).slice(-Math.max(5, ${messagesList.length + 2}));
      return msgs.some(m => (m.textContent || '').toLowerCase().includes(needle));
    })()`);

    const targetLabel = composer.headerName || matchedContact.name;
    const summaryMsg =
      messagesList.length === 1
        ? `Sent "${messagesList[0]}"`
        : `Sent ${messagesList.length} messages (${messagesList[0]} .. ${messagesList[messagesList.length - 1]})`;

    return {
      ok: true,
      method: "cdp_whatsapp_send",
      verifiedChanged: Boolean(verifiedSent),
      url: waTab.url,
      title: waTab.title,
      detail: `${summaryMsg} to ${targetLabel} on WhatsApp Web${verifiedSent ? " (verified in chat)" : ""}`,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_whatsapp_send",
      error: err instanceof Error ? err.message : "WhatsApp Web CDP send failed",
    };
  }
}
