import { getCompactLiveBrowserContext } from "@/lib/browser-cdp";
import { buildDeepCodingContextBlock } from "@/lib/code-quality";
import { matchAutoTriggeredSkills } from "@/lib/skills-store";
import {
  extractSkillDir,
  hasDisableModelInvocationFrontmatter,
  SKILL_RUNTIME_BRIDGE_BLOCK,
} from "@/lib/skills/runtime-bridge";
import { inspectWorkspaceStack } from "@/lib/project-intel";
import { buildLiveScreenContextPrompt } from "@/lib/screen-monitor";
import { buildRepoOperationalBrief } from "@/lib/repo-learning";
import { buildPromptMasterBrief } from "@/lib/prompt-master";
import { buildLazyMcpDirectoryPrompt } from "@/lib/token-optimizer";

interface BuildTurnPromptBlocksInput {
  agentPrefs: import("@/lib/agent-context").AgentPreferences;
  isLocalMode: boolean;
  workspaceMemoryScope: string;
  localCwd: string;
  enabledSkills: import("@/lib/skills-store").InstalledSkill[];
  directInvokedSkill: import("@/lib/skills-store").InstalledSkill | null;
  activeMcpBindings: import("@/lib/mcp-client").ActiveMcpToolBinding[];
  useLazyMcpCatalog: boolean;
  isExplicitDesktopFastTurn: boolean;
  controlCmd: import("@/lib/mouse-control").ParsedControlDeviceCommand;
  isExplicitControlSession: boolean;
  canUseLocalFs: boolean;
  message: string;
  recentContextText: string;
  isPlanMode: boolean;
  isDeepCoding: boolean;
  earlyComplexity: import("@/lib/complexity-router").TurnComplexityDecision;
  isActiveDesktopContext: boolean;
  isDesktopControlTurn: boolean;
  turnMode: import("@/lib/chat/intent-router").ChatTurnMode;
  autoDeepResearch: boolean;
}

export async function buildTurnPromptBlocks({
    agentPrefs,
    isLocalMode,
    workspaceMemoryScope,
    localCwd,
    enabledSkills,
    directInvokedSkill,
    activeMcpBindings,
    useLazyMcpCatalog,
    isExplicitDesktopFastTurn,
    controlCmd,
    isExplicitControlSession,
    canUseLocalFs,
    message,
    recentContextText,
    isPlanMode,
    isDeepCoding,
    earlyComplexity,
    isActiveDesktopContext,
    isDesktopControlTurn,
    turnMode,
    autoDeepResearch,
   }: BuildTurnPromptBlocksInput) {
  const repoOperationalBrief =
    agentPrefs.autoMemoryEnabled && isLocalMode
      ? buildRepoOperationalBrief(workspaceMemoryScope, { cwd: localCwd })
      : { block: "", count: 0, chars: 0 };

  const availableSkillsPool = [
    ...enabledSkills.filter(
      (s) => s.sourceKind !== "external" && !hasDisableModelInvocationFrontmatter(s.content)
    ),
    ...enabledSkills.filter(
      (s) => s.sourceKind === "external" && !hasDisableModelInvocationFrontmatter(s.content)
    ),
  ];
  const promptTokens = new Set(
    (message || "")
      .toLowerCase()
      .split(/[^a-z0-9_-]+/)
      .filter((t) => t.length >= 2)
  );
  const rankSkill = (s: import("@/lib/skills-store").InstalledSkill, idx: number): number => {
    const hay = `${s.slug} ${s.name} ${s.description}`.toLowerCase();
    let score = s.sourceKind !== "external" ? 1 : 0;
    for (const tok of promptTokens) {
      if (s.slug.toLowerCase().includes(tok)) score += 4;
      else if (hay.includes(tok)) score += 2;
    }
    return score * 1000 - idx;
  };
  const topAvailableSkills = availableSkillsPool
    .map((s, idx) => ({ skill: s, rank: rankSkill(s, idx) }))
    .sort((a, b) => b.rank - a.rank)
    .slice(0, 8)
    .map((entry) => entry.skill);
  const hiddenSkillCount = Math.max(0, availableSkillsPool.length - topAvailableSkills.length);
  const skillsPromptBlock =
    topAvailableSkills.length > 0 && !directInvokedSkill
      ? [
          "",
          "<available_skills>",
          hiddenSkillCount > 0
            ? `Top ${topAvailableSkills.length} relevant skills (${hiddenSkillCount} more installed; call read_skill(name) if needed):`
            : "Installed skills (call read_skill(name) only when clearly needed):",
          ...topAvailableSkills.map(
            (s) =>
              `- ${s.slug} (${s.name}): ${s.description.replace(/\s+/g, " ").slice(0, 100)}`
          ),
          "</available_skills>",
        ].join("\n")
      : "";

  const buildMcpPrompt = () => {
    const mcpInstructionBlocks: string[] = [];
    const seenInstructionServers = new Set<string>();
    for (const b of activeMcpBindings) {
      if (!b.serverInstructions || seenInstructionServers.has(b.server.id)) continue;
      seenInstructionServers.add(b.server.id);
      mcpInstructionBlocks.push(
        `<mcp_server_instructions server="${b.server.name}">\n${b.serverInstructions}\n</mcp_server_instructions>`
      );
    }
    const mcpPromptBlock =
      activeMcpBindings.length > 0
        ? useLazyMcpCatalog
          ? buildLazyMcpDirectoryPrompt(activeMcpBindings)
          : [
              "",
              "<connected_mcp_servers>",
              `Live MCP tools attached (${activeMcpBindings.length} mcp__* functions). Call directly when relevant.`,
              ...mcpInstructionBlocks,
              "</connected_mcp_servers>",
            ].join("\n")
        : "";
    return { mcpPromptBlock };
  };
  const { mcpPromptBlock } = buildMcpPrompt();
  const buildDesktopContext = async () => {
    const liveScreenContextBlock = isLocalMode ? buildLiveScreenContextPrompt() : "";
    const shouldProbeBrowserCdp =
      isExplicitDesktopFastTurn &&
      !/\b(roblox|notepad|vlc|calc|calculator|paint|explorer)\b/i.test(controlCmd.instruction);
    const liveBrowserContextBlock = shouldProbeBrowserCdp
      ? await getCompactLiveBrowserContext()
      : "";
    const desktopIntelligenceBlock =
      isExplicitDesktopFastTurn || isExplicitControlSession
        ? [
            "",
            "<bitter_computer_use>",
            "FULL AUTO-INITIATIVE COMPUTER USE ACTIVE — follow Bitter Device Observe -> Act -> Verify loop:",
            "0. SPEED & INITIATIVE FIRST: Minimize total turns! Pick the fastest, cleanest path automatically — for opening/closing apps (Discord, Chrome, Spotify, Notepad, etc.), you may use `control_app` OR Windows CLI (`run_command` with `Stop-Process`/`taskkill`/`Start-Process` — especially for tray apps like Discord that minimize instead of exiting on WM_CLOSE). If an app may already be open, call control_app(action='launch', target='<app>') once. For Chromium browser tabs via CDP (`batch`, `navigate_url`, `search_youtube`, `click_element`, `type_text`, `extract_page`, `eval_js`), act DIRECTLY without taking unnecessary screenshots unless you genuinely need visual `(x_pct, y_pct)` coordinates. For creative/productivity apps supported by Bitter CLI (GIMP, Blender, OBS Studio, LibreOffice, Inkscape, Audacity, Draw.io, Shotcut, Kdenlive, Obsidian, Calibre), prefer Layer-1 `cli-anything-<app> --json` via `run_command` before GUI pixel clicking.",
            "1. OBSERVE WHEN VISUAL: Only when interacting with visual/canvas/Direct3D/unknown UI, call `capture_screenshot(app=...)` (with 0-100% percentage grid) and/or `control_app(action='mouse_position')` / `inspect_app_ui`. For all visual mouse clicks/moves/drags, ALWAYS use `x_pct` and `y_pct` (0-100%) read from the screenshot grid — NEVER pass raw pixels from downscaled screenshots.",
            "2. STAY IN TARGET APP (NO BROWSER DETOUR): If the target desktop/Direct3D/game app (e.g., RobloxPlayerBeta, Notepad, VLC, Discord) is already open, interact DIRECTLY inside that app via `capture_screenshot(app=...)` + `mouse_click(app=..., x_pct=..., y_pct=...)` — NEVER detour into Brave or call `extract_page` unless the user asked for the browser.",
            "3. ACT ATOMICALLY: Prefer `mouse_sequence` when chaining click -> wait -> type -> press_key (e.g. clicking a search box, waiting 150ms, typing a game title with `press_enter=true` in ONE single call!). Use CDP (`batch`, `click_element`, `type_text`, `eval_js`) only for Chromium tabs.",
            "4. EXECUTION-UNTIL-DONE: NEVER stop early to write a manual step-by-step tutorial or list of coordinates for the user when target `(x_pct, y_pct)` is visible. Immediately execute the clicks, typing, scrolling, and Play/Join action until the task is genuinely complete. Skip final `capture_screenshot` if tool results already confirmed success and the user did not request a screenshot.",
            "5. VERIFY STATE: Every mouse action returns `cursor`, `activeWindow`, and `elapsedMs`. If one target doesn't launch gameplay, click a clear game thumbnail card or center Play CTA rather than repeating identical clicks.",
            "6. SAFETY & LANGUAGE LOCK: UAC/OS security dialogs (`consent`, `Windows Security`, `regedit`, `diskpart`) are hard-blocked. If `abortedByKillSwitch` returns true, STOP immediately. ALWAYS reply and write any `ask_user` question in the exact language of the user's message (Indonesian if the user wrote Indonesian).",
            "</bitter_computer_use>",
            ...(isExplicitDesktopFastTurn
              ? [
                  "<desktop_intelligence_rules>",
                  "- Live browser/screen state ALWAYS overrides stale chat history. Never refuse or re-ask based on an old 'not found' reply from earlier in the conversation — execute or inspect live now.",
                  "- NEVER claim an action succeeded ('Selesai', 'terkirim', 'dibuka', 'diputar') unless a tool call in THIS turn actually returned ok: true.",
                  "- For multi-message WhatsApp requests (e.g. 'Test_1 sampai Test_5'), pass messages: ['Test_1', ...] in ONE single control_app(action='whatsapp_send') call.",
                  "- Only call ask_user for WhatsApp contact disambiguation when whatsapp_send actually returns ambiguousContacts with 2+ distinct contacts.",
                  "- To scrape or read data, prices, tables, emails, articles, search results, or forms from ANY open browser tab, call control_app(action='extract_page', tab_match=..., extract_mode='auto') in 1 single call.",
                  "</desktop_intelligence_rules>",
                ]
              : []),
          ].join("\n")
        : "";
    return { liveScreenContextBlock, liveBrowserContextBlock, desktopIntelligenceBlock };
  };
  const { liveScreenContextBlock, liveBrowserContextBlock, desktopIntelligenceBlock } = await buildDesktopContext();
  const workspaceStackInfo = canUseLocalFs ? inspectWorkspaceStack(localCwd) : null;
  const workspaceStackBlock = workspaceStackInfo?.promptBlock ?? "";
  const stackHintSummary = workspaceStackInfo
    ? [...workspaceStackInfo.frameworks, ...workspaceStackInfo.languages].slice(0, 5).join(", ")
    : "";
  const promptMasterBrief = buildPromptMasterBrief({
    message,
    recentContext: recentContextText,
    workspaceCwd: canUseLocalFs ? localCwd : undefined,
    stackHint: stackHintSummary || undefined,
    isDesktopControlTurn: isExplicitDesktopFastTurn,
    isPlanMode,
  });
  const promptMasterBlock = promptMasterBrief?.promptBlock ?? "";
  const deepCodingContextBlock = isDeepCoding
    ? buildDeepCodingContextBlock(canUseLocalFs ? localCwd : null, message, {
        skipHeavyRepoMap: earlyComplexity.skipHeavyRepoMap,
        stackPrecomputed: workspaceStackInfo,
      })
    : "";
  const selectTriggeredSkills = () => {
    const desktopBitterCliSkill =
      !directInvokedSkill &&
      isActiveDesktopContext &&
      /\b(bitter-cli|bitter cli|cli-anything|cli-hub|cli hub|gimp|blender|obs studio|obs|libreoffice|inkscape|audacity|kdenlive|shotcut|draw\.?io|obsidian|calibre|freecad|krita|godot|comfyui|joplin|zotero|musescore|qgis|voidtools|everything search|rekam layar|screen record|edit gambar|edit foto|edit video|edit audio|convert pdf|konversi pdf|3d model|transcribe audio|transkrip audio)\b/i.test(
        message
      )
        ? enabledSkills.find((s) => s.slug.toLowerCase() === "bitter-cli") ?? null
        : null;
    const rawAutoSkills =
      !directInvokedSkill &&
      !isDesktopControlTurn &&
      !isExplicitControlSession &&
      message.trim()
        ? matchAutoTriggeredSkills(message, enabledSkills, 2, recentContextText, { turnMode })
        : desktopBitterCliSkill
          ? [desktopBitterCliSkill]
          : [];
    // Step back Bitter Concise brevity during Auto Deep Research so reports are thorough & cited
    const autoTriggeredSkills = autoDeepResearch
      ? rawAutoSkills.filter(
          (s) => s.slug.toLowerCase() !== "bitter-concise" && s.slug.toLowerCase() !== "caveman"
        )
      : rawAutoSkills;
    const autoSkillsBlock =
      autoTriggeredSkills.length > 0
        ? [
            "",
            SKILL_RUNTIME_BRIDGE_BLOCK,
            ...autoTriggeredSkills.map((s) => {
              const skillDir = extractSkillDir(s.filePath);
              const dirAttr = skillDir ? ` skill_dir="${skillDir}"` : "";
              return `<auto_triggered_skill name="${s.name}" slug="${s.slug}"${dirAttr}>\n${s.content.slice(0, 3_800)}\n</auto_triggered_skill>`;
            }),
          ].join("\n")
        : "";
    return { autoTriggeredSkills, autoSkillsBlock };
  };
  const { autoTriggeredSkills, autoSkillsBlock } = selectTriggeredSkills();
  return {
    promptMasterBlock,
    skillsPromptBlock,
    autoSkillsBlock,
    mcpPromptBlock,
    workspaceStackBlock,
    deepCodingContextBlock,
    liveScreenContextBlock,
    liveBrowserContextBlock,
    desktopIntelligenceBlock,
    repoOperationalBrief,
    autoTriggeredSkills,
   };
}
