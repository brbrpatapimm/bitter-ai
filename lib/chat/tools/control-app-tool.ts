import { parseControlAppParams } from "./control-app-params";
import { executeAuthorizedAppControl } from "./control-app-execution";
import { readMonitorSettings } from "@/lib/screen-monitor";
import { evaluateAppControlSafety } from "@/lib/app-automation";
import type { UserQuestionItem } from "@/lib/types";
import type { ToolExecutionContext, ToolExecutionResult } from "./context";

export async function handleControlApp(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const {
    args,
    controlDeviceAuthorized,
    send,
    chatMessages,
    call,
    historyRows,
    message,
    collectedToolItems,
   } = context;
  const monSettings = readMonitorSettings();
  const ctrlParams = parseControlAppParams(args, controlDeviceAuthorized);

  if (!controlDeviceAuthorized) {
    send("tool_call", {
      name: "control_app",
      path: "Locked (requires /control-device)",
    });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        blocked: true,
        error:
          "Device & mouse control is strictly locked outside /control-device. Instruct the user to invoke `/control-device <instruction>` first.",
      }),
    });
  } else if (monSettings.allowAppControl === false) {
    send("tool_call", {
      name: "control_app",
      path: "Blocked (disabled in Settings)",
    });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        blocked: true,
        error:
          "Desktop App Control is currently turned OFF in Settings -> Monitor. Tell the user they can enable 'Desktop & Computer Use Control' in Settings to allow mouse & desktop automation.",
      }),
    });
  } else {
    const safety = evaluateAppControlSafety(ctrlParams);
    const checkActionApproval = () => {
      const lastPrevAssistant = [...(historyRows ?? [])].find(
        (r) => r.role === "assistant"
      );
      const prevAskedConfirmation = Boolean(
        lastPrevAssistant &&
          /\b(konfirmasi|confirm|tutup|close|hapus|delete|bayar|dock)\b/i.test(
            String(lastPrevAssistant.content || "")
          )
      );
      const msgLooksLikeApproval =
        /\b(ya|yes|iya|confirm|konfirmasi|lanjut|lanjutkan|proceed|ok|oke|setuju|tutup .* sekarang)\b/i.test(
          message
        ) && !/\b(batal|cancel|jangan|tidak|no|belum)\b/i.test(message);

      const isExplicitCloseRequest =
        ctrlParams.action === "window" &&
        ctrlParams.windowAction === "close" &&
        /\b(tutup|close|quit|exit|matikan|kill|hentikan)\b/i.test(message) &&
        !/\b(jangan|batal|cancel)\b/i.test(message);

      const userExplicitlyConfirmed =
        isExplicitCloseRequest || (msgLooksLikeApproval && prevAskedConfirmation);
      return { userExplicitlyConfirmed };
    };
    const { userExplicitlyConfirmed } = checkActionApproval();
    if (safety.hardBlocked) {
      send("tool_call", {
        name: "control_app",
        path: `Blocked (${ctrlParams.action})`,
      });
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify({
          ok: false,
          blockedFatalWindow: true,
          error:
            safety.reason ||
            "Blocked: cannot automate elevated OS security dialogs or protected system windows.",
        }),
      });
    } else if (safety.sensitive && !userExplicitlyConfirmed) {
      const targetLabel =
        ctrlParams.app || ctrlParams.elementName || ctrlParams.target || "aplikasi";
      const isCloseAction =
        ctrlParams.action === "window" && ctrlParams.windowAction === "close";
      const autoConfirmItem: UserQuestionItem = {
        id: `ask_${call.id}`,
        kind: "ask_user",
        status: "pending",
        questions: [
          {
            question: isCloseAction
              ? `Konfirmasi mau tutup ${targetLabel}?`
              : safety.reason || `Konfirmasi aksi pada ${targetLabel}?`,
            options: isCloseAction
              ? [
                  `Ya, tutup ${targetLabel} sekarang (Recommended)`,
                  `Batal — biarkan ${targetLabel} tetap terbuka`,
                ]
              : [
                  "Ya, lanjutkan sekarang (Recommended)",
                  "Batal — jangan lakukan",
                ],
            isMultiSelect: false,
          },
        ],
      };
      const existingAskIdx = collectedToolItems.findIndex(
        (i) => i.kind === "ask_user"
      );
      if (existingAskIdx >= 0) collectedToolItems[existingAskIdx] = autoConfirmItem;
      else collectedToolItems.push(autoConfirmItem);
      send("ask_user", autoConfirmItem);
      send("tool_call", {
        name: "control_app",
        path: `Confirmation needed (${ctrlParams.action})`,
      });
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify({
          ok: false,
          requiresConfirmation: true,
          displayedInteractiveConfirmDock: true,
          reason: safety.reason,
          message:
            "This desktop action is flagged as sensitive and an interactive clickable confirmation dock has ALREADY been shown to the user above the chat input. Briefly confirm with the user and wait for their click before retrying with confirmed=true.",
        }),
      });
    } else {
      return executeAuthorizedAppControl(context, ctrlParams, safety.sensitive);
    }
  }
}
