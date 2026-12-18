export function buildPageExtractScript(mode: string, customSelector: string): string {
  return `(() => {
    const mode = ${JSON.stringify(mode)};
    const customSel = ${JSON.stringify(customSelector)};
    const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const isVisible = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const st = window.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };

    const queryDeepAll = (sel) => {
      const res = [];
      const walk = (root, depth) => {
        if (!root || depth > 3) return;
        try { res.push(...Array.from(root.querySelectorAll(sel))); } catch {}
        try {
          for (const el of root.querySelectorAll('*')) {
            if (el.shadowRoot) walk(el.shadowRoot, depth + 1);
          }
        } catch {}
      };
      walk(document, 0);
      return res;
    };

    const metadata = {};
    const can = document.querySelector('link[rel="canonical"]');
    if (can?.href) metadata.canonical = can.href;
    for (const m of document.querySelectorAll('meta[name], meta[property]')) {
      const key = (m.getAttribute('property') || m.getAttribute('name') || '').trim();
      const val = (m.getAttribute('content') || '').trim();
      if (!key || !val) continue;
      if (/^(description|og:title|og:description|og:type|og:site_name|article:published_time|article:author|product:price:amount|product:price:currency)$/i.test(key)) {
        metadata[key] = val.slice(0, 300);
      }
    }

    const jsonLd = [];
    for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
      if (jsonLd.length >= 6) break;
      try { jsonLd.push(JSON.parse(s.textContent || '')); } catch {}
    }

    const headings = [];
    for (const h of queryDeepAll('h1, h2, h3, h4')) {
      if (headings.length >= 30) break;
      if (!isVisible(h)) continue;
      const t = norm(h.innerText || h.textContent);
      if (t && t.length <= 160) headings.push(h.tagName.toLowerCase() + ': ' + t);
    }

    const tables = [];
    if (mode === 'auto' || mode === 'tables') {
      const cellTextWithPrimaryLink = (cell) => {
        const text = norm(cell.innerText || cell.textContent);
        if (!text) return '';
        const anchors = Array.from(cell.querySelectorAll('a[href]')).filter((a) => {
          const href = String(a.href || '').trim();
          const aTxt = norm(a.innerText || a.textContent);
          return /^https?:\\/\\//i.test(href) && aTxt.length >= 4 && !/^(hide|vote|login|discuss|past|comments?)$/i.test(aTxt);
        });
        if (anchors.length > 0) {
          const best = anchors.find((a) => a.closest('.titleline, h1, h2, h3, h4')) || anchors[0];
          const bestText = norm(best.innerText || best.textContent);
          const bestHref = String(best.href || '').trim().slice(0, 260);
          if (bestText && bestHref && !text.includes(bestHref)) {
            const extra = text.replace(bestText, '').trim();
            const combined = extra ? ('[' + bestText + '](' + bestHref + ') ' + extra) : ('[' + bestText + '](' + bestHref + ')');
            return combined.slice(0, 320);
          }
        }
        return text;
      };

      const toMdTable = (rowsData) => {
        const cleanRows = rowsData.filter((r) => r.some(Boolean)).slice(0, 31);
        if (cleanRows.length < 2) return '';
        const colCount = Math.min(12, Math.max(...cleanRows.map((r) => r.length)));
        if (colCount < 2) return '';
        const pad = (r) => Array.from({ length: colCount }, (_, i) => (r[i] || '').replace(/\\|/g, '/').slice(0, 260));
        const header = pad(cleanRows[0]);
        const sep = header.map(() => '---');
        return [
          '| ' + header.join(' | ') + ' |',
          '| ' + sep.join(' | ') + ' |',
          ...cleanRows.slice(1).map((r) => '| ' + pad(r).join(' | ') + ' |'),
        ].join('\\n');
      };

      for (const tbl of queryDeepAll('table')) {
        if (tables.length >= 8) break;
        if (!isVisible(tbl)) continue;
        const rowsData = Array.from(tbl.querySelectorAll('tr')).map((tr) =>
          Array.from(tr.querySelectorAll('th, td')).map((c) => cellTextWithPrimaryLink(c))
        );
        const md = toMdTable(rowsData);
        if (md) tables.push(md);
      }
      for (const grid of queryDeepAll('[role="table"], [role="grid"]')) {
        if (tables.length >= 8) break;
        if (!isVisible(grid) || grid.tagName.toLowerCase() === 'table') continue;
        const rowsData = Array.from(grid.querySelectorAll('[role="row"]')).map((r) =>
          Array.from(r.querySelectorAll('[role="columnheader"], [role="rowheader"], [role="gridcell"], [role="cell"]')).map((c) => norm(c.innerText || c.textContent))
        );
        const md = toMdTable(rowsData);
        if (md) tables.push(md);
      }
    }

    const items = [];
    const seenItem = new Set();
    if (mode === 'auto' || mode === 'items') {
      const priceRx = /((?:Rp\\s?|IDR\\s?|US\\$|\\$|€|£|¥)\\s?\\d[\\d.,]*|\\d[\\d.,]*\\s?(?:rb|k|jt|juta|USD|IDR))/i;
      const cardSelectors = customSel
        ? [customSel]
        : [
            'tr.athing',
            'article',
            '[role="listitem"]',
            'ytd-video-renderer, ytd-rich-item-renderer, ytd-playlist-renderer',
            '[data-testid*="product" i], [data-testid*="card" i], [data-testid*="item" i]',
            '.product-card, .item-card, .search-result, .repo-list-item, [class*="productCard" i], [class*="card" i]',
            'li',
          ];
      for (const sel of cardSelectors) {
        if (items.length >= 35) break;
        for (const el of queryDeepAll(sel)) {
          if (items.length >= 35) break;
          if (!isVisible(el) || el.closest('nav, footer')) continue;
          const r = el.getBoundingClientRect();
          const minHeight = sel === 'tr.athing' ? 16 : 28;
          if (r.height < minHeight || r.width < 100 || r.height > 750) continue;
          const titleEl =
            el.querySelector('.titleline > a[href], h1, h2, h3, h4, [data-testid*="title" i], #video-title, [class*="title" i], [class*="name" i]') ||
            (el.matches('a') ? el : el.querySelector('a[href]'));
          const linkEl =
            (titleEl && titleEl.matches && titleEl.matches('a[href]') ? titleEl : null) ||
            (titleEl && titleEl.closest ? titleEl.closest('a[href]') : null) ||
            (titleEl && titleEl.querySelector ? titleEl.querySelector('a[href]') : null) ||
            (el.matches('a') ? el : el.querySelector('a[href]'));
          const title = norm(titleEl?.getAttribute('title') || titleEl?.innerText || titleEl?.textContent);
          if (!title || title.length < 3 || title.length > 160) continue;
          const siblingMeta =
            sel === 'tr.athing' && el.nextElementSibling
              ? norm(el.nextElementSibling.innerText || el.nextElementSibling.textContent)
              : '';
          const fullTxt = norm((el.innerText || el.textContent || '') + (siblingMeta ? ' ' + siblingMeta : ''));
          if (!fullTxt || fullTxt.length < 6) continue;
          const key = title.toLowerCase();
          if (seenItem.has(key)) continue;
          seenItem.add(key);
          const pm = priceRx.exec(fullTxt);
          const price = pm ? pm[1].trim() : undefined;
          const meta = (siblingMeta || fullTxt.replace(title, '').trim()).slice(0, 180) || undefined;
          const href = linkEl?.href ? String(linkEl.href).slice(0, 320) : undefined;
          items.push({ title, ...(price ? { price } : {}), ...(meta ? { meta } : {}), ...(href ? { href } : {}) });
        }
        if (items.length >= 6) break;
      }
    }

    const formFields = [];
    if (mode === 'auto' || mode === 'forms') {
      for (const el of queryDeepAll('input, textarea, select, [role="textbox"], [role="combobox"], [role="radiogroup"]')) {
        if (formFields.length >= 30) break;
        if (!isVisible(el)) continue;
        const tag = el.tagName.toLowerCase();
        const type = (el.getAttribute('type') || el.getAttribute('role') || tag).toLowerCase();
        if (type === 'hidden') continue;
        let label = el.getAttribute('aria-label') || el.getAttribute('placeholder') || '';
        if (!label && el.id) {
          const lbl = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
          if (lbl) label = lbl.textContent || '';
        }
        if (!label) {
          const wrap = el.closest('label, [role="listitem"]');
          label = wrap?.querySelector('span, div, label')?.textContent || '';
        }
        label = norm(label).slice(0, 120) || '(unlabeled field)';
        const value = tag === 'select'
          ? norm(el.options?.[el.selectedIndex]?.textContent || el.value)
          : norm(el.value !== undefined ? String(el.value) : (el.innerText || el.textContent));
        const options = tag === 'select'
          ? Array.from(el.options || []).map((o) => norm(o.textContent)).filter(Boolean).slice(0, 12)
          : el.getAttribute('role') === 'radiogroup'
            ? Array.from(el.querySelectorAll('[role="radio"]')).map((r) => norm(r.getAttribute('aria-label') || r.textContent)).filter(Boolean).slice(0, 12)
            : undefined;
        formFields.push({
          label,
          type,
          ...(value ? { value: value.slice(0, 120) } : {}),
          ...(el.required || el.getAttribute('aria-required') === 'true' ? { required: true } : {}),
          ...(options && options.length > 0 ? { options } : {}),
        });
      }
    }

    const links = [];
    if (mode === 'auto' || mode === 'links') {
      const seenLinks = new Set();
      const trivialLinkRe = /^(hide|past|new|newest|front|ask|show|jobs|submit|login|logout|vote|reply|flag|next|more)$/i;
      for (const a of queryDeepAll('a[href]')) {
        if (links.length >= 60) break;
        if (!isVisible(a) || a.closest('nav, footer')) continue;
        const href = String(a.href || '').trim();
        const text = norm(a.innerText || a.textContent || a.getAttribute('aria-label') || '');
        if (!href.startsWith('http') || !text || seenLinks.has(href)) continue;
        if (mode === 'auto' && (trivialLinkRe.test(text) || /\\/(?:from\\?site=|user\\?id=|vote\\?)/i.test(href))) continue;
        seenLinks.add(href);
        links.push({ text: text.slice(0, 120), href: href.slice(0, 320) });
      }
    }

    let mainText = '';
    if (mode === 'auto' || mode === 'article') {
      const targetRoot =
        (customSel && document.querySelector(customSel)) ||
        document.querySelector('article') ||
        document.querySelector('main, [role="main"]') ||
        document.body;
      if (targetRoot) {
        const clone = targetRoot.cloneNode(true);
        for (const junk of clone.querySelectorAll('script, style, noscript, svg, template, nav, footer, aside')) {
          junk.remove();
        }
        mainText = (clone.innerText || clone.textContent || '')
          .replace(/\\n{3,}/g, '\\n\\n')
          .trim()
          .slice(0, 7500);
      }
    }

    let pageType = 'generic';
    if (items.some((it) => Boolean(it.price)) || /product/i.test(JSON.stringify(jsonLd).slice(0, 400))) {
      pageType = 'ecommerce';
    } else if (tables.length > 0) {
      pageType = 'table_dashboard';
    } else if (formFields.length >= 4 && mainText.length < 2500) {
      pageType = 'form';
    } else if (document.querySelector('video') && /youtube|vimeo|twitch/i.test(location.hostname)) {
      pageType = 'media';
    } else if (document.querySelector('article') && mainText.length > 600) {
      pageType = 'article';
    } else if (items.length >= 5) {
      pageType = 'feed_list';
    }

    return {
      url: location.href,
      title: document.title,
      pageType,
      metadata,
      jsonLd: jsonLd.slice(0, 4),
      headings,
      tables,
      items,
      formFields,
      mainText,
      links,
    };
  })()`;
}
