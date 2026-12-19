import { test } from "vitest";
import assert from "node:assert/strict";

test("pdf-ocr-initiative-and-clean-checkpoints: blocks heavy OCR pip timeouts, demotes scaledown & deduplicates partial checkpoints", async () => {
  const hiq = (await import(
    "@/lib/harness-iq"
  )) as typeof import("@/lib/harness-iq");
  const mdl = (await import(
    "@/lib/models"
  )) as typeof import("@/lib/models");
  const mf = (await import(
    "@/lib/model-failover"
  )) as typeof import("@/lib/model-failover");

  const prompt = hiq.buildHighIqLocalSystemPrompt({
    localCwd: "C:\\Demo",
    controlDeviceAuthorized: true,
    hasEnabledSkills: true,
    autoSubagentsEnabled: true,
  });
  assert.ok(prompt.length < 2900, `Core prompt must stay < 2900 chars (got ${prompt.length})`);
  assert.ok(/convert_pdf_to_editable_pptx/i.test(prompt), "Core prompt must direct PDF->PPTX to convert_pdf_to_editable_pptx");

  const vd = (await import(
    "@/lib/visual-doc"
  )) as typeof import("@/lib/visual-doc");
  const missingPdf = vd.convertPdfToVisualEditablePptx("C:\\nonexistent_file_12345.pdf", "C:\\out.pptx");
  assert.equal(missingPdf.ok, false);
  assert.match(missingPdf.error || "", /not found/i);

  const ocrRecovery = hiq.withToolRecovery(
    "run_command",
    { command: "pip install paddlepaddle --quiet" },
    { exitCode: 124, output: "Command timed out" }
  );
  assert.ok(
    ocrRecovery.suggestedRecovery && /Windows\.Media\.Ocr/i.test(ocrRecovery.suggestedRecovery),
    "Heavy OCR pip timeout must pivot immediately to Windows native WinRT OCR"
  );

  assert.equal(
    mdl.isNonAgentOrLowQualityModel("openrouter::scaledown/toolcall:free"),
    true,
    "Weak scaledown router model must be excluded from auto agent pool"
  );

  const partial = mf.buildPartialAssistantContent(
    "",
    [
      { kind: "run_command", command: "pip install pymupdf", status: "executed" },
      { kind: "run_command", command: "pip install pymupdf", status: "executed" },
      { kind: "run_command", command: "python convert.py", status: "executed" },
    ],
    "Interrupted by gateway error."
  );
  assert.ok(partial.includes("pip install pymupdf"), "Partial checkpoint must include actual command");
  assert.equal(
    (partial.match(/pip install pymupdf/g) ?? []).length,
    1,
    "Consecutive duplicate partial checkpoint lines must be collapsed"
  );
});
