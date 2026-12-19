import { test } from "vitest";
import assert from "node:assert/strict";

test("unopened-domain-deferral: catches 'belum membuka artikelnya' / 'Domains to check' & safely pills bare domains", async () => {
  const sg = (await import(
    "@/lib/stream-guard"
  )) as typeof import("@/lib/stream-guard");
  const uc = (await import(
    "@/lib/url-citation"
  )) as typeof import("@/lib/url-citation");

  const idUnopened = [
    "### Domain yang perlu dicek",
    "Sebelumnya disebut domain berikut, tetapi saya belum membuka artikelnya:",
    "- patronnews.co.id",
    "- minangkabausumbarnews.com",
    "- senandungkabar.com",
    "- kompas.com",
    "- kabarminang.com",
    "- nusatime.id",
    "",
    "### Langkah selanjutnya",
  ].join("\n");
  assert.equal(
    sg.looksLikePassiveDeferral(idUnopened, 'cari berita tentang "Salman Chan"'),
    true,
    "Indonesian unopened-domain list must trigger proactive follow-through"
  );

  const enUnopened =
    "Domains to check — I haven't opened these articles yet:\n- reuters.com\n- kompas.com";
  assert.equal(
    sg.looksLikePassiveDeferral(enUnopened, "find news articles about this person"),
    true,
    "English unopened-domain list must trigger proactive follow-through symmetrically"
  );

  const bareList = uc.splitTextWithBareDomains("patronnews.co.id");
  assert.equal(bareList.length, 1);
  assert.equal(bareList[0].type, "domain");
  if (bareList[0].type === "domain") {
    assert.equal(bareList[0].href, "https://patronnews.co.id");
    assert.equal(bareList[0].label, "patronnews");
  }

  const multiInline = uc.splitTextWithBareDomains("Sumber: kompas.com, nusatime.id dan kabarminang.com.");
  const domains = multiInline.filter((s) => s.type === "domain");
  assert.equal(domains.length, 3);

  // Must NEVER false-positive on code filenames, emails, paths, or version numbers
  const safeProse = uc.splitTextWithBareDomains(
    "Edit app/api/chat/route.ts, next.config.js, main.rs, package.json, v0.1.0, atau email admin@kompas.com."
  );
  assert.equal(
    safeProse.some((s) => s.type === "domain"),
    false,
    "Bare-domain splitter must never link source files, emails, or version numbers"
  );
});
