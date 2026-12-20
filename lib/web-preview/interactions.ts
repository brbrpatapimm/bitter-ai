import type { InteractionAuditResult, PreviewInteractionStep } from "./types";
import type { EphemeralCdpClient } from "./cdp-client";

export const DOM_AUDIT_EXPRESSION = `(() => {
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const sw = document.documentElement.scrollWidth;
  const sh = document.documentElement.scrollHeight;
  const overflowing = [];
  const seen = new Set();
  const nodes = document.querySelectorAll('body *');
  for (let i = 0; i < nodes.length && overflowing.length < 6; i++) {
    const el = nodes[i];
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (rect.right > vw + 2) {
      const tag = el.tagName.toLowerCase();
      const idPart = el.id ? '#' + el.id : '';
      const clsPart = typeof el.className === 'string' && el.className.trim()
        ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.')
        : '';
      const sel = tag + idPart + clsPart;
      if (!seen.has(sel)) {
        seen.add(sel);
        overflowing.push({
          selector: sel,
          rightPx: Math.round(rect.right),
          overflowPx: Math.round(rect.right - vw),
          widthPx: Math.round(rect.width)
        });
      }
    }
  }
  const imgs = Array.from(document.images || []);
  const brokenImgs = imgs.filter(img => !img.complete || img.naturalWidth === 0).length;
  const fonts = [];
  if (document.fonts) {
    document.fonts.forEach(f => {
      if (f.status === 'loaded' && !fonts.includes(f.family)) {
        fonts.push(f.family.replace(/^["']|["']$/g, ''));
      }
    });
  }
  const h1 = document.querySelector('h1');
  return JSON.stringify({
    title: document.title || '',
    scrollWidth: sw,
    clientWidth: vw,
    scrollHeight: sh,
    horizontalOverflowPx: Math.max(0, sw - vw),
    overflowingElements: overflowing,
    imgCount: imgs.length,
    brokenImgCount: brokenImgs,
    svgCount: document.querySelectorAll('svg').length,
    fontsLoaded: fonts.slice(0, 8),
    h1Text: h1 ? (h1.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 120) : ''
  });
})()`;

const STATE_SNAPSHOT_EXPRESSION = `(() => {
  const bodyText = (document.body?.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 2000);
  const inputs = Array.from(document.querySelectorAll('input,textarea,select')).slice(0, 20).map(el => el.value || '').join('|');
  const overlays = Array.from(document.querySelectorAll('[class*="overlay"],[class*="modal"],[role="dialog"]'))
    .map(el => {
      const st = window.getComputedStyle(el);
      return (el.id || el.className) + ':' + st.display + ':' + st.visibility + ':' + st.opacity;
    }).join('|');
  let canvasHash = null;
  const canvases = Array.from(document.querySelectorAll('canvas'));
  if (canvases.length > 0) {
    try {
      let h = 2166136261;
      for (const c of canvases.slice(0, 3)) {
        const ctx = c.getContext('2d');
        if (!ctx || c.width <= 0 || c.height <= 0) continue;
        const data = ctx.getImageData(0, 0, c.width, c.height).data;
        const step = Math.max(4, Math.floor(data.length / 4096) * 4);
        for (let i = 0; i < data.length; i += step) {
          h = Math.imul(h ^ data[i] ^ (data[i + 1] << 8) ^ (data[i + 2] << 16), 16777619) >>> 0;
        }
      }
      canvasHash = String(h);
    } catch {
      canvasHash = 'tainted';
    }
  }
  return JSON.stringify({ domSig: bodyText + '||' + inputs + '||' + overlays, canvasHash });
})()`;

export const LAZY_IMAGE_SWEEP_EXPRESSION = `(async () => {
  const imgs = Array.from(document.images || []);
  for (const img of imgs) {
    if (img.loading === 'lazy') img.loading = 'eager';
  }
  const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  if (maxY > 0 && imgs.length > 0) {
    window.scrollTo(0, Math.floor(maxY * 0.5));
    await new Promise(r => setTimeout(r, 90));
    window.scrollTo(0, maxY);
    await new Promise(r => setTimeout(r, 120));
    window.scrollTo(0, 0);
  }
  await Promise.race([
    Promise.all(imgs.map(img => img.complete ? Promise.resolve() : new Promise(res => {
      img.addEventListener('load', res, { once: true });
      img.addEventListener('error', res, { once: true });
    }))),
    new Promise(r => setTimeout(r, 1500))
  ]);
  return true;
})()`;

const KEY_CODE_MAP: Record<string, { code: string; keyCode: number }> = {
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  Enter: { code: "Enter", keyCode: 13 },
  Escape: { code: "Escape", keyCode: 27 },
  Space: { code: "Space", keyCode: 32 },
  " ": { code: "Space", keyCode: 32 },
  Tab: { code: "Tab", keyCode: 9 },
};

interface StepRunCounters {
  executed: number;
  assertionsPassed: number;
  assertionsFailed: number;
  details: string[];
  errors: string[];
}

async function runInputStep(
  cdp: EphemeralCdpClient,
  step: PreviewInteractionStep,
  state: StepRunCounters
): Promise<boolean> {
  if (step.action === "wait") {
    const ms = Math.max(50, Math.min(3000, Number(step.waitMs) || 350));
    await new Promise((r) => setTimeout(r, ms));
    state.details.push(`wait(${ms}ms)`);
    state.executed += 1;
    return true;
  }
  if (step.action === "click" && step.selector) {
    const selJson = JSON.stringify(step.selector);
    const r = await cdp.send("Runtime.evaluate", {
      expression: `(() => { const el = document.querySelector(${selJson}); if (!el) return 'NOT_FOUND'; el.scrollIntoView({ block: 'center' }); el.click(); return 'CLICKED:' + el.tagName.toLowerCase(); })()`,
      returnByValue: true,
    });
    const val = String((r.result as { value?: unknown } | undefined)?.value || "");
    if (val === "NOT_FOUND") state.errors.push(`click(${step.selector}): element not found`);
    else {
      state.details.push(`click(${step.selector}) -> ${val}`);
      state.executed += 1;
    }
    await new Promise((r) => setTimeout(r, Math.max(80, Math.min(1500, Number(step.waitMs) || 220))));
    return true;
  }
  if (step.action === "press" && step.key) {
    const rawKey = step.key === "Space" ? " " : step.key;
    const meta = KEY_CODE_MAP[step.key] || KEY_CODE_MAP[rawKey] || {
      code: rawKey.length === 1 ? `Key${rawKey.toUpperCase()}` : rawKey,
      keyCode: rawKey.length === 1 ? rawKey.toUpperCase().charCodeAt(0) : 0,
    };
    const keyPayload = { key: rawKey, code: meta.code, windowsVirtualKeyCode: meta.keyCode, nativeVirtualKeyCode: meta.keyCode };
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", ...keyPayload });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...keyPayload });
    state.details.push(`press(${step.key})`);
    state.executed += 1;
    await new Promise((r) => setTimeout(r, Math.max(120, Math.min(1500, Number(step.waitMs) || 300))));
    return true;
  }
  if (step.action === "type" && step.text !== undefined) {
    if (step.selector) {
      await cdp.send("Runtime.evaluate", {
        expression: `(() => { const el = document.querySelector(${JSON.stringify(step.selector)}); if (el) { el.focus(); } })()`,
      });
    }
    await cdp.send("Input.insertText", { text: String(step.text) });
    state.details.push(`type(${step.selector || "focused"}, len=${String(step.text).length})`);
    state.executed += 1;
    await new Promise((r) => setTimeout(r, Math.max(80, Math.min(1500, Number(step.waitMs) || 180))));
    return true;
  }
  return false;
}

async function runAssertionStep(
  cdp: EphemeralCdpClient,
  step: PreviewInteractionStep,
  state: StepRunCounters
): Promise<void> {
  if (step.action === "assert_text" && step.text !== undefined) {
    const expected = String(step.text);
    const selJson = step.selector ? JSON.stringify(step.selector) : "null";
    const evalRes = await cdp.send("Runtime.evaluate", {
      expression: `(() => { const root = ${selJson} ? document.querySelector(${selJson}) : document.body; if (!root) return { found: false }; const txt = (root.innerText || root.textContent || ""); return { found: txt.toLowerCase().includes(${JSON.stringify(expected.toLowerCase())}) }; })()`,
      returnByValue: true,
    });
    const found = Boolean((evalRes.result as { value?: { found?: boolean } } | undefined)?.value?.found);
    if (found) {
      state.assertionsPassed += 1;
      state.details.push(`assert_text("${expected.slice(0, 32)}" OK)`);
    } else {
      state.assertionsFailed += 1;
      state.errors.push(`assert_text failed: "${expected.slice(0, 60)}" not found${step.selector ? ` in ${step.selector}` : ""}`);
    }
  } else if (step.action === "assert_selector" && step.selector) {
    const selJson = JSON.stringify(step.selector);
    const evalRes = await cdp.send("Runtime.evaluate", {
      expression: `(() => { const el = document.querySelector(${selJson}); if (!el) return false; const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return s.display !== 'none' && s.visibility !== 'hidden' && (r.width > 0 || r.height > 0); })()`,
      returnByValue: true,
    });
    const okSel = Boolean((evalRes.result as { value?: boolean } | undefined)?.value);
    if (okSel) {
      state.assertionsPassed += 1;
      state.details.push(`assert_selector(${step.selector} OK)`);
    } else {
      state.assertionsFailed += 1;
      state.errors.push(`assert_selector failed: "${step.selector}" missing or hidden`);
    }
  } else if (step.action === "assert_absent" && step.selector) {
    const evalRes = await cdp.send("Runtime.evaluate", {
      expression: `(() => !document.querySelector(${JSON.stringify(step.selector)}))()`,
      returnByValue: true,
    });
    const okAbs = Boolean((evalRes.result as { value?: boolean } | undefined)?.value);
    if (okAbs) {
      state.assertionsPassed += 1;
      state.details.push(`assert_absent(${step.selector} OK)`);
    } else {
      state.assertionsFailed += 1;
      state.errors.push(`assert_absent failed: "${step.selector}" is still present in DOM`);
    }
  }
}

export async function runPreviewInteractions(
  cdp: EphemeralCdpClient,
  steps: PreviewInteractionStep[]
): Promise<InteractionAuditResult> {
  const state: StepRunCounters = { executed: 0, assertionsPassed: 0, assertionsFailed: 0, details: [], errors: [] };
  const evalState = async (): Promise<{ domSig: string; canvasHash: string | null }> => {
    try {
      const r = await cdp.send("Runtime.evaluate", { expression: STATE_SNAPSHOT_EXPRESSION, returnByValue: true });
      const raw = (r.result as { value?: unknown } | undefined)?.value;
      if (typeof raw === "string") return JSON.parse(raw) as { domSig: string; canvasHash: string | null };
    } catch {
      // ignore
    }
    return { domSig: "", canvasHash: null };
  };

  const before = await evalState();
  for (const step of steps.slice(0, 12)) {
    try {
      const handled = await runInputStep(cdp, step, state);
      if (!handled) await runAssertionStep(cdp, step, state);
    } catch (err) {
      state.errors.push(`${step.action}: ${err instanceof Error ? err.message : "failed"}`);
    }
  }

  await new Promise((r) => setTimeout(r, 380));
  const after = await evalState();
  const domChanged = before.domSig !== after.domSig;
  const canvasChanged =
    before.canvasHash !== null && after.canvasHash !== null && before.canvasHash !== "tainted"
      ? before.canvasHash !== after.canvasHash
      : null;

  return {
    stepsExecuted: state.executed,
    domChanged,
    canvasChanged,
    anyStateChanged: domChanged || canvasChanged === true,
    assertionsPassed: state.assertionsPassed,
    assertionsFailed: state.assertionsFailed,
    details: state.details,
    errors: state.errors,
  };
}
