import { test } from "vitest";
import * as hermes from "@/lib/bitter-guards";
import * as skillsStore from "@/lib/skills-store";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("tier1-harness: batch edit_file, node-read loop breaker, skill routing, & live preview_web", async () => {
  const ci = (await import(
    "@/lib/code-intel"
  )) as typeof import("@/lib/code-intel");
  const pm = (await import(
    "@/lib/prompt-master"
  )) as typeof import("@/lib/prompt-master");
  const wp = (await import(
    "@/lib/web-preview"
  )) as typeof import("@/lib/web-preview");
  const sg = (await import(
    "@/lib/stream-guard"
  )) as typeof import("@/lib/stream-guard");

  assert.ok(sg.formatAutoStepForTool("preview_web", { target: "index.html" }).title.includes("index.html"));
  assert.ok(sg.formatAutoStepForTool("generate_image", { save_path: "assets/hero.jpg" }).title.includes("hero.jpg"));

  // A) Atomic batch edit_file (succeeds atomically AND aborts cleanly with 0 writes when any edit fails)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-tier1-"));
  try {
    const sampleFile = path.join(tmpDir, "page.html");
    const origHtml = "<h1>Old Title</h1>\n<p>Old copy</p>\n<footer>Old foot</footer>\n";
    fs.writeFileSync(sampleFile, origHtml, "utf8");

    const badBatch = ci.editLocalFileBatch(
      sampleFile,
      [
        { target: "<h1>Old Title</h1>", replacement: "<h1>New Title</h1>" },
        { target: "DOES_NOT_EXIST", replacement: "X" },
      ],
      tmpDir
    );
    assert.equal(badBatch.ok, false, "Batch edit must abort if any hunk fails");
    assert.equal(fs.readFileSync(sampleFile, "utf8"), origHtml, "Aborted batch must leave file untouched");

    const okBatch = ci.editLocalFileBatch(
      sampleFile,
      [
        { target: "<h1>Old Title</h1>", replacement: "<h1>New Title</h1>" },
        { target: "<p>Old copy</p>", replacement: "<p>Sharp copy</p>" },
        { target: "<footer>Old foot</footer>", replacement: "<footer>Clean foot</footer>" },
      ],
      tmpDir
    );
    assert.equal(okBatch.ok, true);
    assert.equal(okBatch.appliedEdits, 3);
    assert.equal(
      fs.readFileSync(sampleFile, "utf8"),
      "<h1>New Title</h1>\n<p>Sharp copy</p>\n<footer>Clean foot</footer>\n"
    );

    // B) ToolLoopBreaker blocks `node -e ... readFileSync` after 2 shell reads while allowing `writeFileSync`,
    //    AND resets verification repeat counts + cools file churn across edit -> preview_web polish cycles
    const nodeLoopBreaker = new hermes.ToolLoopBreaker();
    for (let i = 0;i < 2;i++) {
      const res = nodeLoopBreaker.checkAndRecord(
        "run_command",
        JSON.stringify({
          command: `node -e "const fs = require('fs'); const lines = fs.readFileSync('index.html', 'utf8').split(/\\r?\\n/); console.log(lines[${i * 100}]);"`,
        })
      );
      assert.equal(res.allowed, true);
    }
    const blockedNodeRead = nodeLoopBreaker.checkAndRecord(
      "run_command",
      JSON.stringify({
        command: `node -e "const fs = require('fs'); const lines = fs.readFileSync('index.html', 'utf8').split(/\\r?\\n/); console.log(lines[500]);"`,
      })
    );
    assert.equal(blockedNodeRead.allowed, false, "3rd consecutive node -e readFileSync must be blocked");
    assert.equal(blockedNodeRead.reason, "discovery_loop");
    assert.ok(blockedNodeRead.message?.includes("edit_file"));

    const nodeWriteRes = nodeLoopBreaker.checkAndRecord(
      "run_command",
      JSON.stringify({ command: `node -e "require('fs').writeFileSync('out.txt', 'ok')"` })
    );
    assert.equal(nodeWriteRes.allowed, true, "Mutating node -e writeFileSync must reset discovery loop");

    const polishBreaker = new hermes.ToolLoopBreaker();
    for (let cycle = 0;cycle < 6;cycle++) {
      assert.equal(
        polishBreaker.checkAndRecord(
          "edit_file",
          JSON.stringify({ path: "index.html", target: `t${cycle}`, replacement: `r${cycle}` }),
          path.join(tmpDir, "index.html")
        ).allowed,
        true,
        `Polish edit cycle ${cycle} should be allowed`
      );
      assert.equal(
        polishBreaker.checkAndRecord("preview_web", JSON.stringify({ target: "index.html" })).allowed,
        true,
        `preview_web after edit cycle ${cycle} must not hit exact_repeat`
      );
    }

    // B2) Static HTML/CSS/JS workspace verification via runProjectVerification
    const pi = (await import(
      "@/lib/project-intel"
    )) as typeof import("@/lib/project-intel");
    const staticDir = path.join(tmpDir, "static-site");
    fs.mkdirSync(staticDir, { recursive: true });
    fs.writeFileSync(path.join(staticDir, "index.html"), "<!doctype html><html><head><style>body{}</style></head><body><h1>OK</h1></body></html>", "utf8");
    fs.writeFileSync(path.join(staticDir, "app.js"), "const ok = 1 + 1;\nconsole.log(ok);\n", "utf8");
    const staticOk = await pi.runProjectVerification(staticDir, "auto");
    assert.equal(staticOk.ok, true, `Static web verify should pass: ${staticOk.output}`);
    assert.equal(staticOk.command, "static-web-verify");

    fs.writeFileSync(path.join(staticDir, "app.js"), "const broken = (; \n", "utf8");
    const staticBad = await pi.runProjectVerification(staticDir, "auto");
    assert.equal(staticBad.ok, false, "Static web verify must catch JS syntax errors");

    // C) Skill routing: greenfield landing page prefers hallmark (not unslop); README stubs skipped; explicit slash skips competing design skills
    const fakeSkills = [
      {
        id: "test:unslop",
        slug: "unslop",
        name: "unslop",
        description: "Polish existing vibecoded UI",
        content: "---\nname: unslop\n---\nPolish UI",
        enabled: true,
        sourceKind: "bitter" as const,
        sourceLabel: "Bitter AI",
        removable: true,
        filePath: "/tmp/unslop/SKILL.md",
      },
      {
        id: "test:hallmark",
        slug: "hallmark",
        name: "hallmark",
        description: "Design skill for new websites and landing pages",
        content: "---\nname: hallmark\n---\nBuild designed pages",
        enabled: true,
        sourceKind: "bitter" as const,
        sourceLabel: "Bitter AI",
        removable: true,
        filePath: "/tmp/hallmark/SKILL.md",
      },
      {
        id: "test:impeccable-readme",
        slug: "impeccable",
        name: "impeccable",
        description: "Impeccable README stub",
        content: "# Impeccable\nFrom your project root:\n```bash\nnpx impeccable install\n```",
        enabled: true,
        sourceKind: "bitter" as const,
        sourceLabel: "Bitter AI",
        removable: true,
        filePath: "/tmp/impeccable/SKILL.md",
      },
    ];
    assert.equal(skillsStore.isReadmeInstallStubSkill(fakeSkills[2]), true);
    assert.equal(skillsStore.isReadmeInstallStubSkill(fakeSkills[1]), false);

    const greenfieldMatches = skillsStore.matchAutoTriggeredSkills(
      "Buatkan saya website landing page tema hitam putih",
      fakeSkills,
      2
    );
    assert.ok(greenfieldMatches.some((s) => s.slug === "hallmark"), "Greenfield landing page should trigger hallmark");
    assert.equal(greenfieldMatches.some((s) => s.slug === "unslop"), false, "Greenfield landing page must NOT auto-inject unslop");
    assert.equal(greenfieldMatches.some((s) => s.slug === "impeccable"), false, "README stub skill must be skipped");

    const polishMatches = skillsStore.matchAutoTriggeredSkills(
      "Tolong unslop dan rapikan tampilan halaman ini",
      fakeSkills,
      2
    );
    assert.ok(polishMatches.some((s) => s.slug === "unslop"), "Explicit polish/unslop prompt should trigger unslop");

    const explicitSlashMatches = skillsStore.matchAutoTriggeredSkills(
      "/impeccable Buatkan saya website landing page hitam putih",
      fakeSkills,
      2
    );
    assert.equal(explicitSlashMatches.some((s) => s.slug === "unslop"), false, "Explicit slash command must not auto-inject competing design skills");

    // D) Prompt Master non-generic direction contract for underspecified landing-page prompt
    const pmBrief = pm.buildPromptMasterBrief({
      message: "Buatkan website landing page tema hitam putih",
      workspaceCwd: tmpDir,
    });
    assert.ok(pmBrief?.promptBlock.includes("Design Studio"), "Underspecified landing page prompt must warn against generic Design Studio boilerplate");

    // E) Live headless preview_web overflow detection on real Chromium if installed
    if (wp.findInstalledChromiumBinary()) {
      const overflowHtml = path.join(tmpDir, "overflow_test.html");
      fs.writeFileSync(
        overflowHtml,
        "<!doctype html><html><head><meta name='viewport' content='width=device-width,initial-scale=1'><title>Preview Test</title><style>body{margin:0;background:#111;color:#fff}.wide-box{width:900px;height:80px;background:#333}</style></head><body><h1>Monolith Test</h1><div class='wide-box'>Overflow</div></body></html>",
        "utf8"
      );
      const prev = await wp.previewWebPage({
        target: overflowHtml,
        cwd: tmpDir,
        waitMs: 300,
      });
      assert.equal(prev.ok, true, `previewWebPage failed: ${prev.error}`);
      assert.equal(prev.viewports.length, 2, "Should capture desktop and mobile");
      const desktopVp = prev.viewports.find((v) => v.name === "desktop");
      const mobileVp = prev.viewports.find((v) => v.name === "mobile");
      assert.ok(desktopVp && fs.existsSync(desktopVp.screenshotPath) && desktopVp.bytes > 1000);
      assert.ok(mobileVp && mobileVp.horizontalOverflowPx > 400, "Mobile viewport must detect 900px horizontal overflow");
      assert.ok(mobileVp.overflowingElements.some((el) => el.selector.includes("wide-box")));
      // Clean up generated preview screenshots
      for (const vp of prev.viewports) {
        try {
          if (fs.existsSync(vp.screenshotPath)) fs.unlinkSync(vp.screenshotPath);
        } catch {
          // ignore
        }
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
