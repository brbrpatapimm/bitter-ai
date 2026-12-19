import { test } from "vitest";
import assert from "node:assert/strict";

test("deep-research-redirects-deferral-and-u9-pills: decodes Bing/DDG/Google redirects, extracts quoted person, catches passive deferral & formats U9 domain pills", async () => {
  const wt = (await import(
    "@/lib/web-tools"
  )) as typeof import("@/lib/web-tools");
  const dr = (await import(
    "@/lib/deep-research"
  )) as typeof import("@/lib/deep-research");
  const sg = (await import(
    "@/lib/stream-guard"
  )) as typeof import("@/lib/stream-guard");
  const uc = (await import(
    "@/lib/url-citation"
  )) as typeof import("@/lib/url-citation");

  // 1. Bing base64url redirect unwrapping
  const rawTarget = "https://patronnews.co.id/2026/11/salman-chan-pariaman";
  const bingB64 = Buffer.from(rawTarget, "utf8").toString("base64url");
  assert.equal(
    wt.unwrapSearchRedirectUrl(`https://www.bing.com/ck/a?!&&p=abc&u=a1${bingB64}&ntb=1`),
    rawTarget,
    "Bing ck/a base64url redirect must unwrap to direct article URL"
  );
  assert.equal(
    wt.unwrapSearchRedirectUrl(
      `https://duckduckgo.com/l/?uddg=${encodeURIComponent(rawTarget)}&rut=123`
    ),
    rawTarget,
    "DuckDuckGo uddg redirect must unwrap to direct article URL"
  );
  assert.equal(
    wt.unwrapSearchRedirectUrl(
      `https://www.google.com/url?q=${encodeURIComponent(rawTarget)}&sa=U`
    ),
    rawTarget,
    "Google /url?q= redirect must unwrap to direct article URL"
  );

  // 2. Quoted person entity extraction in buildResearchAngles (drops Indonesian filler)
  const personAngles = dr.buildResearchAngles(
    'deep research cari tentang nama orang "Salman Chan" kalau sudah bertemu kasi link nya juga'
  );
  assert.ok(personAngles.length >= 3, "Quoted person research must generate focused sub-queries");
  assert.equal(personAngles[0], '"Salman Chan"', "First sub-query must be exact quoted entity");
  assert.ok(
    !personAngles.some((q) => /kalau sudah bertemu/i.test(q)),
    "Filler phrase must be stripped from research sub-queries"
  );

  // 3. Passive deferral detector catches early deferral when user requested links
  assert.equal(
    sg.looksLikePassiveDeferral(
      "Sumber hanya redirect. Jika Anda mau, saya bisa mencari artikel aslinya di situs-situs tersebut dan memberi URL langsungnya.",
      'deep research cari tentang nama orang "Salman Chan" kalau sudah bertemu kasi link nya juga'
    ),
    true,
    "Passive deferral offering to search links later must trigger proactive follow-through"
  );
  assert.equal(
    sg.looksLikePassiveDeferral(
      "Berikut ringkasan artikel lengkapnya beserta link sumber di atas.",
      'deep research cari tentang nama orang "Salman Chan" kasi link nya juga'
    ),
    false,
    "Completed reply without deferral must not trigger follow-through nudge"
  );

  // 4. U9 Inline URL citation short domain labels
  assert.equal(uc.extractShortDomainLabel("https://github.com/org/repo"), "github");
  assert.equal(uc.extractShortDomainLabel("https://regional.kompas.com/read/2026/11/04"), "kompas");
  assert.equal(uc.extractShortDomainLabel("https://patronnews.co.id/artikel/123"), "patronnews");
  assert.equal(uc.extractShortDomainLabel("https://en.wikipedia.org/wiki/Tauri"), "wikipedia");
  assert.equal(uc.extractShortDomainLabel("https://docs.rs/tauri/latest"), "docs.rs");
});
