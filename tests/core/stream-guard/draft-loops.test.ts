import { test } from "vitest";
import * as hermes from "@/lib/bitter-guards";
import assert from "node:assert/strict";

test("anti-infinite-loop: preserves substantive answer with update_plan & catches repeated long drafts", async () => {
  const securityReport =
    "Berikut adalah hasil Security Review Menyeluruh pada codebase proyek Website-SMPN24padang: ditemukan celah autentikasi pada route admin, validasi input API yang belum ketat di endpoint form, serta eksposur konfigurasi sensitif di sisi client.";

  assert.equal(
    hermes.isSubstantiveReplyWithPlanOnly([{ name: "update_plan" }], securityReport),
    true,
    "Substantive final report + update_plan must be preserved instead of wiped"
  );
  assert.equal(
    hermes.isSubstantiveReplyWithPlanOnly([{ name: "read_file" }], securityReport),
    false,
    "Non-plan tool call must still strip intermediate draft prose"
  );
  assert.equal(
    hermes.isSubstantiveReplyWithPlanOnly([{ name: "update_plan" }], "Checking..."),
    false,
    "Short intermediate preamble + update_plan must not prematurely exit"
  );

  const sig1 = hermes.computeDraftSignature(securityReport);
  const sig2 = hermes.computeDraftSignature(securityReport.replace("  ", " "));
  assert.ok(sig1.length === 180, "Long draft must produce normalized 180-char signature");
  assert.equal(sig1, sig2, "Repeated identical draft must match signature");
  assert.equal(hermes.computeDraftSignature("Short status"), "", "Short drafts must not trigger duplicate-draft exit");
});
