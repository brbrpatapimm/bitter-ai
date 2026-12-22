import { expect, test } from "@playwright/test";
import { evaluateBaselineStability } from "../../lib/testing/visual-evidence";

const FIXTURE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; font-family: monospace; }
  body { margin: 0; background: #0f1010; color: #f4f4f5; padding: 16px; }
  .card { border: 1px solid #2a2a2d; border-radius: 10px; padding: 14px; max-width: 560px; }
  .row { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
  .status { font-size: 12px; padding: 2px 8px; border: 1px solid #3f6f54; border-radius: 6px; color: #8ab89d; }
  .actions { display: flex; gap: 8px; margin-top: 12px; }
  button { font-size: 12px; padding: 6px 12px; border-radius: 6px; border: 1px solid #3a3a3f; background: #1c1c1f; color: #f4f4f5; cursor: pointer; }
  button:focus-visible { outline: 2px solid #8ab89d; outline-offset: 2px; }
  .hidden { display: none; }
</style>
</head>
<body>
  <main class="card" role="region" aria-label="Approval fixture">
    <div class="row">
      <h1 id="title" style="font-size:14px;margin:0;">src/parser.ts</h1>
      <span id="status" class="status" data-status="verify">verified</span>
    </div>
    <p id="summary" style="font-size:12px;color:#a1a1aa;margin:8px 0 0;">1 file modified · 0 errors</p>
    <div class="actions">
      <button id="approve" type="button">Approve</button>
      <button id="cancel" type="button">Cancel</button>
    </div>
  </main>
  <script>
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        document.getElementById("status").textContent = "cancelled";
        document.getElementById("status").setAttribute("data-status", "cancelled");
        document.getElementById("cancel").focus();
      }
    });
  </script>
</body>
</html>`;

test("FK46A–FK46B: 5 identical screenshots at 1280x800, 390x844 overflow check, keyboard Escape cancel, and mutation detection", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.setContent(FIXTURE_HTML);
  const card = page.getByRole("region", { name: "Approval fixture" });

  // FK46A: 5 deterministic captures must produce identical SHA-256 digests
  const shots: Buffer[] = [];
  for (let i = 0; i < 5; i += 1) {
    shots.push(await card.screenshot({ animations: "disabled" }));
  }
  const stability = evaluateBaselineStability(shots, 5);
  expect(stability.stable).toBe(true);
  expect(stability.uniqueDigests).toHaveLength(1);

  // Mobile 390x844 horizontal overflow guard
  await page.setViewportSize({ width: 390, height: 844 });
  const overflowPx = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth
  );
  expect(overflowPx).toBeLessThanOrEqual(2);

  // Keyboard Tab -> Approve focus -> Escape cancels approval and shifts focus
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Approve" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("#status")).toHaveText("cancelled");
  await expect(page.getByRole("button", { name: "Cancel" })).toBeFocused();

  // FK46B: Hiding Approve button or swapping status must be detected by DOM + visual checks
  await page.evaluate(() => {
    document.getElementById("approve")?.classList.add("hidden");
  });
  await expect(page.getByRole("button", { name: "Approve" })).toBeHidden();
  const mutatedShot = await card.screenshot({ animations: "disabled" });
  expect(Buffer.compare(shots[0], mutatedShot)).not.toBe(0);
});
