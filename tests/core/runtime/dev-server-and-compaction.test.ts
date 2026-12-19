import { test } from "vitest";
import * as hermes from "@/lib/bitter-guards";
import * as skillsStore from "@/lib/skills-store";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ChatCompressionMessage } from "@/lib/bitter-guards";

test("tier2-harness: background dev server lifecycle, media-hunt breaker & semantic compaction", async () => {
  const ds = (await import(
    "@/lib/dev-server"
  )) as typeof import("@/lib/dev-server");
  const wp = (await import(
    "@/lib/web-preview"
  )) as typeof import("@/lib/web-preview");
  const sg = (await import(
    "@/lib/stream-guard"
  )) as typeof import("@/lib/stream-guard");

  assert.ok(sg.formatAutoStepForTool("manage_dev_server", { action: "start", command: "npm run dev" }).title.includes("npm run dev"));
  assert.ok(sg.formatAutoStepForTool("manage_dev_server", { action: "stop" }).title.toLowerCase().includes("stop"));

  // Unfulfilled action announcement guard (catches Claude/LLM narration-only 0-tool stops)
  assert.equal(
    sg.looksLikeUnfulfilledActionAnnouncement(
      "Saya akan langsung membuatnya. Konsep yang saya pilih: **Vantage**, platform monitoring server, jadi tema dark system bisa dipakai di dua arti.",
      "/openui buatkan saya website login landing page tema dark system"
    ),
    true
  );
  assert.equal(
    sg.looksLikeUnfulfilledActionAnnouncement(
      "I'll build the monochrome landing page and login view right now.",
      "build a dark login landing page"
    ),
    true
  );
  assert.equal(
    sg.looksLikeUnfulfilledActionAnnouncement(
      "Saya akan langsung membuatnya:\n```html\n<h1>Done</h1>\n```",
      "buatkan website landing page"
    ),
    false,
    "Replies that already contain fenced code blocks must not be nudged"
  );
  assert.equal(
    sg.looksLikeUnfulfilledActionAnnouncement(
      "DNS adalah sistem penamaan domain yang menerjemahkan nama host ke IP.",
      "apa itu DNS?"
    ),
    false
  );
  assert.equal(
    skillsStore.isReadmeInstallStubSkill({
      id: "test:openui",
      slug: "openui",
      name: "openui",
      description: "OpenUI README",
      content: "# OpenUI\n```bash\nnpx @openuidev/cli@latest create --name genui-chat-app\n```",
      enabled: true,
      sourceKind: "bitter",
      sourceLabel: "Bitter AI",
      removable: true,
      filePath: "/tmp/openui/SKILL.md",
    }),
    true
  );

  // ACP Claude bridge prompt sanitizer removes contradictory "native JSON only / no <tool_call>" rule
  const cpc = (await import(
    "@/lib/cli-provider-compat"
  )) as typeof import("@/lib/cli-provider-compat");
  const rewrittenSys = cpc.sanitizeAcpBridgePromptText(
    "4. WINDOWS & TOOL HYGIENE: Call declared tools via native JSON only — no internal self-talk or raw `<tool_call>`/`<think>` text."
  );
  assert.equal(rewrittenSys.includes("native JSON only"), false, "Must strip contradictory native JSON rule for ACP bridge");
  assert.ok(rewrittenSys.includes("<tool_call>"), "Must direct ACP models to Bitter XML <tool_call>");

  // StreamSanitizer hides ACP_NATIVE_TOOL_REJECTED_MARKER from visible UI while keeping it in rawText
  const acpSan = new sg.StreamSanitizer();
  const acpPayload = `Saya akan langsung membuatnya.\n${sg.ACP_NATIVE_TOOL_REJECTED_MARKER}`;
  let acpVis = "";
  for (let i = 0;i < acpPayload.length;i += 5) {
    acpVis += acpSan.push(acpPayload.slice(i, i + 5));
  }
  acpVis += acpSan.flush();
  assert.equal(acpVis.includes("bitter_acp_native_tool_rejected"), false, "Marker must never leak into visible chat");
  assert.equal(acpSan.rawText.includes(sg.ACP_NATIVE_TOOL_REJECTED_MARKER), true, "rawText must preserve rejection marker for route recovery");

  // Native ACP tool-call translator converts Claude native write_file / edit_file / run_command / search_web cleanly
  const allowedSet = new Set(["write_file", "edit_file", "read_file", "run_command", "web_search"]);
  const trWrite = cpc.translateAcpNativeToolCall(
    {
      toolCallId: "toolu_vrtx_01abc",
      name: "write_file",
      args: { Path: "C:\\Demo\\index.html", Content: "<h1>OK</h1>" },
    },
    allowedSet
  );
  assert.ok(trWrite && trWrite.name === "write_file");
  assert.deepEqual(JSON.parse(trWrite!.arguments), { path: "C:\\Demo\\index.html", content: "<h1>OK</h1>" });

  const trBatchEdit = cpc.translateAcpNativeToolCall(
    {
      name: "edit_file",
      rawInput: {
        Path: "C:\\Demo\\index.html",
        Edits: [{ Target: "<h1>OK</h1>", Replacement: "<h1>NEW</h1>" }],
      },
    },
    allowedSet
  );
  assert.ok(trBatchEdit && trBatchEdit.name === "edit_file");
  assert.deepEqual(JSON.parse(trBatchEdit!.arguments), {
    path: "C:\\Demo\\index.html",
    edits: [{ target: "<h1>OK</h1>", replacement: "<h1>NEW</h1>" }],
  });

  const trCmd = cpc.translateAcpNativeToolCall(
    { name: "run_command", args: { CommandLine: "npm test" } },
    allowedSet
  );
  assert.ok(trCmd && trCmd.name === "run_command");
  assert.deepEqual(JSON.parse(trCmd!.arguments), { command: "npm test" });

  const trBlocked = cpc.translateAcpNativeToolCall(
    { name: "write_file", args: { Path: "a.txt", Content: "x" } },
    new Set(["web_search"])
  );
  assert.equal(trBlocked, null, "Must never translate tools not in declaredToolNames");

  // Web-search spam loop breaker halts 9th consecutive web_search without scrape_url & resets after scrape_url
  const searchBreaker = new hermes.ToolLoopBreaker();
  for (let i = 0;i < 8;i++) {
    assert.equal(
      searchBreaker.checkAndRecord("web_search", JSON.stringify({ query: `person query ${i}` })).allowed,
      true
    );
  }
  const blockedSearch = searchBreaker.checkAndRecord(
    "web_search",
    JSON.stringify({ query: "person query 9" })
  );
  assert.equal(blockedSearch.allowed, false, "9th consecutive web_search must trigger search_loop");
  assert.equal(blockedSearch.reason, "search_loop");
  assert.equal(
    searchBreaker.checkAndRecord("scrape_url", JSON.stringify({ url: "https://example.org/profile" })).allowed,
    true
  );
  assert.equal(
    searchBreaker.checkAndRecord("web_search", JSON.stringify({ query: "follow-up query" })).allowed,
    true,
    "scrape_url must reset consecutiveWebSearches"
  );

  // A) Media-Hunt Loop Breaker stops excessive generate_image/inspect_image loops after 6 calls
  const mediaBreaker = new hermes.ToolLoopBreaker();
  for (let i = 0;i < 6;i++) {
    const r = mediaBreaker.checkAndRecord(
      i % 2 === 0 ? "generate_image" : "inspect_image",
      JSON.stringify({ prompt: `watch ${i}`, path: `assets/w${i}.jpg` })
    );
    assert.equal(r.allowed, true);
  }
  const blockedMedia = mediaBreaker.checkAndRecord(
    "generate_image",
    JSON.stringify({ prompt: "watch 7" })
  );
  assert.equal(blockedMedia.allowed, false, "7th image hunt call must be blocked");
  assert.equal(blockedMedia.reason, "media_loop");
  // Writing code cools media hunt budget
  assert.equal(
    mediaBreaker.checkAndRecord("write_file", JSON.stringify({ path: "index.html", content: "<h1>OK</h1>" }), "index.html").allowed,
    true
  );
  assert.equal(
    mediaBreaker.checkAndRecord("inspect_image", JSON.stringify({ path: "assets/final.jpg" })).allowed,
    true
  );

  // B) Semantic Compaction Digest preserves generated visual assets, preview_web results, and active dev servers
  const semMsgs: ChatCompressionMessage[] = [
    { role: "system", content: "System" },
    { role: "user", content: "Build SORA watch landing page" },
    {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "c_img",
          type: "function",
          function: { name: "generate_image", arguments: JSON.stringify({ prompt: "mechanical watch" }) },
        },
        {
          id: "c_srv",
          type: "function",
          function: { name: "manage_dev_server", arguments: JSON.stringify({ action: "start", command: "npm run dev" }) },
        },
      ],
    },
    {
      role: "tool",
      tool_call_id: "c_img",
      content: JSON.stringify({ ok: true, relativePath: "assets/sora-hero.jpg", provider: "gemini-image" }),
    },
    {
      role: "tool",
      tool_call_id: "c_srv",
      content: JSON.stringify({ ok: true, serverId: "srv_demo", running: true, url: "http://127.0.0.1:4321" }),
    },
    {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "c_prev",
          type: "function",
          function: { name: "preview_web", arguments: JSON.stringify({ target: "http://127.0.0.1:4321" }) },
        },
      ],
    },
    {
      role: "tool",
      tool_call_id: "c_prev",
      content: JSON.stringify({
        ok: true,
        targetUrl: "http://127.0.0.1:4321",
        summary: "Rendered cleanly across 2 viewport(s) with 0 horizontal overflow.",
        viewports: [{ name: "desktop" }],
      }),
    },
    { role: "user", content: "Tail message " + "z".repeat(1600) },
    { role: "assistant", content: "Tail reply " + "y".repeat(1600) },
  ];
  const compacted = hermes.compressConversationHistory(semMsgs, 3800);
  const digestMsg = compacted.find(
    (m) => m.role === "system" && typeof m.content === "string" && m.content.includes("Context Compressor Digest")
  );
  assert.ok(digestMsg && typeof digestMsg.content === "string");
  assert.ok(digestMsg!.content!.includes("assets/sora-hero.jpg"), "Digest must preserve generated asset path");
  assert.ok(digestMsg!.content!.includes("http://127.0.0.1:4321"), "Digest must preserve active dev server URL");
  assert.ok(digestMsg!.content!.includes("0 horizontal overflow"), "Digest must preserve preview_web summary");

  const nudge = hermes.buildSemanticContinuationNudge({
    remainingSteps: 3,
    touchedFiles: ["index.html"],
    hadPreviewOrVerify: false,
    runningServerUrls: ["srv_demo (http://127.0.0.1:4321)"],
  });
  assert.ok(nudge.includes("preview_web") && nudge.includes("srv_demo"));

  // C) Real Background Dev Server start -> logs -> live localhost preview_web -> clean stop
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-tier2-srv-"));
  const testPort = 18700 + Math.floor(Math.random() * 400);
  let startedId = "";
  try {
    const serverScript = path.join(tmpDir, "srv.js");
    fs.writeFileSync(
      serverScript,
      `const http = require('http');
const s = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><html><head><title>Live Dev</title></head><body><h1>Live Dev Server OK</h1><div style="height:2200px"></div><img loading="lazy" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" width="10" height="10"></body></html>');
});
s.listen(${testPort}, '127.0.0.1', () => console.log('Listening on http://127.0.0.1:${testPort}'));
`,
      "utf8"
    );
    const started = await ds.startDevServer({
      command: `node "${serverScript}"`,
      cwd: tmpDir,
      port: testPort,
      waitMs: 8000,
    });
    assert.equal(started.ok, true, `startDevServer failed: ${started.error}`);
    assert.equal(started.ready, true, "Dev server must report ready=true");
    assert.ok(started.serverId);
    startedId = started.serverId!;
    assert.equal(started.url, `http://127.0.0.1:${testPort}`);
    assert.ok(ds.listDevServers().some((s) => s.serverId === startedId));
    const logCheck = ds.getDevServerLogs(startedId, 20);
    assert.equal(logCheck.ok, true);
    assert.ok((logCheck.logs ?? []).some((l) => l.includes(String(testPort))));

    if (wp.findInstalledChromiumBinary()) {
      const livePrev = await wp.previewWebPage({
        target: started.url!,
        cwd: tmpDir,
        viewports: [{ name: "desktop", width: 1280, height: 800, mobile: false }],
        fullPage: true,
        waitMs: 300,
      });
      assert.equal(livePrev.ok, true, `Live preview_web failed: ${livePrev.error}`);
      assert.equal(livePrev.viewports[0]?.h1Text, "Live Dev Server OK");
      assert.equal(livePrev.viewports[0]?.brokenImgCount, 0, "Auto-scroll must load below-the-fold lazy image");
      for (const vp of livePrev.viewports) {
        try {
          if (fs.existsSync(vp.screenshotPath)) fs.unlinkSync(vp.screenshotPath);
        } catch {
          // ignore
        }
      }
    }

    const stopped = ds.stopDevServer(startedId);
    assert.equal(stopped.ok, true);
    assert.equal(stopped.stopped, true);
    startedId = "";
    assert.equal(ds.listDevServers().some((s) => s.serverId === stopped.serverId), false);
  } finally {
    if (startedId) ds.stopDevServer(startedId);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
