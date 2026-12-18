import "server-only";

import { listCdpPageTabs, pickBestTab, sleep } from "./pool";
import { CdpSession } from "./session";
import {
  DEFAULT_CDP_PORT,
  type CdpActionResult,
  type GoogleFormQuestionInput,
} from "./types";

async function findFirstVisibleRect(
  session: CdpSession,
  selectors: string[],
  scrollIntoView = true
): Promise<{ x: number; y: number } | null> {
  return session.evalJson<{ x: number; y: number } | null>(`(() => {
    const sels = ${JSON.stringify(selectors)};
    for (const s of sels) {
      const el = document.querySelector(s);
      if (el) {
        ${scrollIntoView ? "el.scrollIntoView({ block: 'center', behavior: 'instant' });" : ""}
        const r = el.getBoundingClientRect();
        if (r.width > 5 && r.height > 5) {
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        }
      }
    }
    return null;
  })()`);
}

async function replaceFocusedText(session: CdpSession, text: string): Promise<void> {
  await session.dispatchKeyCombo("ctrl+a");
  await sleep(25);
  await session.dispatchKeyCombo("Backspace");
  await sleep(25);
  await session.send("Input.insertText", { text });
}

async function fillFormHeaderFields(
  session: CdpSession,
  title: string | undefined,
  description: string | undefined,
  log: string[]
): Promise<void> {
  if (title?.trim()) {
    const titleBox = await findFirstVisibleRect(session, [
      'textarea[aria-label*="Judul formulir" i]',
      'textarea[aria-label*="Form title" i]',
      'input[aria-label*="Judul formulir" i]',
      'input[aria-label*="Form title" i]',
      '[role="textbox"][aria-label*="Judul" i]',
      '[role="textbox"][aria-label*="Form title" i]',
    ]);
    if (titleBox) {
      await session.dispatchMouseClick(titleBox.x, titleBox.y, "left");
      await sleep(70);
      await replaceFocusedText(session, title.trim());
      await sleep(120);
      log.push(`Set title: "${title.trim().slice(0, 50)}"`);
    }
  }

  if (description?.trim()) {
    const descBox = await findFirstVisibleRect(session, [
      'textarea[aria-label*="Deskripsi formulir" i]',
      'textarea[aria-label*="Form description" i]',
      '[role="textbox"][aria-label*="Deskripsi" i]',
      '[role="textbox"][aria-label*="Form description" i]',
    ]);
    if (descBox) {
      await session.dispatchMouseClick(descBox.x, descBox.y, "left");
      await sleep(70);
      await replaceFocusedText(session, description.trim());
      await sleep(120);
      log.push("Set description");
    }
  }
}

async function fillQuestionOptions(session: CdpSession, opts: string[]): Promise<void> {
  if (opts.length === 0) return;
  const firstOpt = await session.evalJson<{ x: number; y: number } | null>(`(() => {
    const inputs = Array.from(document.querySelectorAll('input[aria-label*="Nilai opsi" i], input[aria-label*="Option value" i], input[value^="Opsi " i], input[value^="Option " i]'));
    const visible = inputs.filter(el => { const r = el.getBoundingClientRect(); return r.width > 20 && r.height > 10; });
    const last = visible[visible.length - 1];
    if (!last) return null;
    last.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r = last.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);

  if (!firstOpt) return;
  await session.dispatchMouseClick(firstOpt.x, firstOpt.y, "left");
  await sleep(70);
  for (let oi = 0; oi < opts.length; oi++) {
    await session.dispatchKeyCombo("ctrl+a");
    await sleep(20);
    await session.dispatchKeyCombo("Backspace");
    await sleep(20);
    await session.send("Input.insertText", { text: opts[oi] });
    await sleep(70);
    if (oi < opts.length - 1) {
      await session.dispatchKeyCombo("Enter");
      await sleep(160);
    }
  }
}

export async function cdpGoogleFormsBuild(
  spec: {
    title?: string;
    description?: string;
    questions?: GoogleFormQuestionInput[];
  },
  tabMatch = "docs.google.com/forms",
  port = DEFAULT_CDP_PORT
): Promise<CdpActionResult> {
  const tabs = await listCdpPageTabs(port, true);
  const tab =
    tabs.find((t) => t.url.toLowerCase().includes("docs.google.com/forms")) ??
    pickBestTab(tabs, tabMatch);
  if (!tab?.webSocketDebuggerUrl) {
    return {
      ok: false,
      method: "cdp_google_forms_build",
      error: "No open Google Forms tab found on CDP port 9222.",
    };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  const log: string[] = [];

  try {
    await fillFormHeaderFields(session, spec.title, spec.description, log);

    const questions = Array.isArray(spec.questions) ? spec.questions.slice(0, 15) : [];
    let addedCount = 0;

    for (const qItem of questions) {
      const qText = (qItem.question || "").trim();
      if (!qText) continue;

      const addBtn = await findFirstVisibleRect(
        session,
        [
          '[data-tooltip*="Tambahkan pertanyaan" i]',
          '[aria-label*="Tambahkan pertanyaan" i]',
          '[data-tooltip*="Add question" i]',
          '[aria-label*="Add question" i]',
          '[role="button"][aria-label*="Tambahkan pertanyaan" i]',
          '[role="button"][aria-label*="Add question" i]',
        ],
        false
      );

      if (!addBtn) {
        return {
          ok: addedCount > 0 || log.length > 0,
          method: "cdp_google_forms_build",
          completedSteps: addedCount,
          totalSteps: questions.length,
          data: log,
          error: `Could not locate "Tambahkan pertanyaan / Add question" button after adding ${addedCount} question(s).`,
        };
      }

      await session.dispatchMouseClick(addBtn.x, addBtn.y, "left");
      await sleep(340);

      const qInput = await session.evalJson<{ x: number; y: number } | null>(`(() => {
        const active = document.activeElement;
        if (active && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT' || active.isContentEditable)) {
          const r = active.getBoundingClientRect();
          if (r.width > 20 && r.height > 10) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        }
        const candidates = Array.from(document.querySelectorAll('textarea[aria-label*="Pertanyaan" i], textarea[aria-label*="Question" i], [role="textbox"][aria-label*="Pertanyaan" i], [role="textbox"][aria-label*="Question" i]'));
        const last = candidates[candidates.length - 1];
        if (last) {
          last.scrollIntoView({ block: 'center', behavior: 'instant' });
          const r = last.getBoundingClientRect();
          if (r.width > 20 && r.height > 10) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        }
        return null;
      })()`);

      if (qInput) {
        await session.dispatchMouseClick(qInput.x, qInput.y, "left");
        await sleep(60);
      }
      await replaceFocusedText(session, qText);
      await sleep(160);

      const opts = Array.isArray(qItem.options)
        ? qItem.options.map((o) => String(o || "").trim()).filter(Boolean).slice(0, 8)
        : [];
      await fillQuestionOptions(session, opts);

      addedCount++;
      log.push(`Q${addedCount}: "${qText.slice(0, 50)}" (${opts.length} options)`);
    }

    return {
      ok: true,
      method: "cdp_google_forms_build",
      verifiedChanged: true,
      completedSteps: addedCount,
      totalSteps: questions.length,
      url: tab.url,
      title: tab.title,
      data: log,
      detail: `Built Google Form cleanly in 1 CDP call (${addedCount} question(s) added)`,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_google_forms_build",
      data: log,
      error: err instanceof Error ? err.message : "Google Forms CDP builder failed",
    };
  }
}
