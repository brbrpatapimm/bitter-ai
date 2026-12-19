import { isOneOf } from "@/lib/chat/tools/arguments";
import { controlDesktopApp, type ControlAppParams } from "@/lib/app-automation";
import type { UserQuestionItem } from "@/lib/types";
import type { ToolExecutionContext, ToolExecutionResult } from "./context";

function formatControlAction(ctrlParams: ControlAppParams) {
  return ctrlParams.action === "media"
      ? `${ctrlParams.app || "System"} · ${ctrlParams.mediaAction}`
      : ctrlParams.elementName
        ? `${ctrlParams.app || "App"} · ${ctrlParams.elementName}`
        : `${ctrlParams.app || ctrlParams.target || "Desktop"} · ${ctrlParams.action}`;
}

export async function executeAuthorizedAppControl(context: ToolExecutionContext, ctrlParams: ControlAppParams, sensitive: boolean): Promise<ToolExecutionResult> {
  const { computerUseGuard, send, chatMessages, call, toolTurn, toolsUsed, pendingSystemNudges, collectedToolItems, strategyTracker } = context;
  const READ_ONLY_CONTROL_ACTIONS = new Set<ControlAppParams["action"]>([
    "mouse_position",
    "list_apps",
    "list_tabs",
    "extract_page",
    "check_page_health",
  ]);
  const guardCheck = computerUseGuard.checkAndRecord(
    `control_app:${ctrlParams.action}`,
    ctrlParams,
    { readOnly: READ_ONLY_CONTROL_ACTIONS.has(ctrlParams.action) }
  );
  if (!guardCheck.allowed) {
    send("tool_call", {
      name: "control_app",
      path: `Halted (${ctrlParams.action})`,
    });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        blockedByGuard: true,
        error: guardCheck.reason,
      }),
    });
    return;
  }
  const label = formatControlAction(ctrlParams);
  send("status", {
    status: ctrlParams.action.startsWith("mouse_")
      ? "Controlling mouse..."
      : "Controlling desktop app...",
  });
  send("tool_call", {
    name: "control_app",
    path: label,
  });
  const ctrlRes = await controlDesktopApp(ctrlParams);
  toolTurn.hadDesktopControl = true;
  toolTurn.lastDesktopAction = ctrlParams.action;
  if (
    ctrlRes.ok &&
    (isOneOf(ctrlParams.action, ["mouse_click", "mouse_move", "mouse_drag", "mouse_sequence", "click_element", "click_xy", "type_text", "press_key", "media", "whatsapp_send", "google_forms_build", "batch"]))
  ) {
    toolTurn.hadMouseOrTypeAction = true;
  }
  toolsUsed.push(`control_app:${ctrlParams.action}`);
  // If 2+ contacts closely match on WhatsApp Web, auto-display clickable QuestionDock!
  if (ctrlRes.ambiguousContacts && ctrlRes.ambiguousContacts.length >= 2) {
    const msgToSend = (ctrlParams.text || "").replace(/"/g, "'");
    const disambigItem: UserQuestionItem = {
      id: `ask_wa_${call.id}`,
      kind: "ask_user",
      status: "pending",
      questions: [
        {
          question: `Ditemukan ${ctrlRes.ambiguousContacts.length} kontak mendekati "${ctrlParams.contact || ""}" — pilih kontak tujuan:`,
          options: [
            ...ctrlRes.ambiguousContacts.slice(0, 5).map((name, idx) =>
              idx === 0
                ? `Kirim "${msgToSend}" ke ${name} (Recommended)`
                : `Kirim "${msgToSend}" ke ${name}`
            ),
            "Batal — jangan kirim",
          ],
          isMultiSelect: false,
        },
      ],
    };
    const existingAskIdx = collectedToolItems.findIndex((i) => i.kind === "ask_user");
    if (existingAskIdx >= 0) collectedToolItems[existingAskIdx] = disambigItem;
    else collectedToolItems.push(disambigItem);
    send("ask_user", disambigItem);
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ...ctrlRes,
        displayedInteractiveQuestionDock: true,
        instruction:
          "Multiple matching contacts were found and an interactive clickable QuestionDock has ALREADY been displayed above the user's chat input. Briefly ask the user to pick the contact and wait for their click.",
      }),
    });
  } else {
    // If a previously confirmed sensitive action executed, clear any stale ask_user dock
    if (sensitive && ctrlRes.ok) {
      const staleAskIdx = collectedToolItems.findIndex((i) => i.kind === "ask_user");
      if (staleAskIdx >= 0) collectedToolItems.splice(staleAskIdx, 1);
      send("clear_ask_user", {});
    }
    const ctrlReflection = strategyTracker.record(
      "control_app",
      ctrlParams.action,
      ctrlRes.ok,
      ctrlRes.error
    );
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify(ctrlRes),
    });
    if (ctrlRes.abortedByKillSwitch) {
      computerUseGuard.latchKillSwitch(
        ctrlRes.killSwitchReason || "Kill-switch triggered"
      );
      pendingSystemNudges.push(
        "EMERGENCY KILL-SWITCH TRIGGERED: The user manually moved the mouse (>38px), moved into the top-left safety corner, or pressed Esc. IMMEDIATELY STOP calling control_app/mouse actions and inform the user clearly that device control has been safely halted."
      );
    } else if (ctrlReflection) {
      pendingSystemNudges.push(ctrlReflection);
    }
  }
}
