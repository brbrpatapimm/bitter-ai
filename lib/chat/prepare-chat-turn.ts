import { prepareUserContext } from "@/lib/chat/turn-user-context";
import { prepareChatHistory } from "@/lib/chat/turn-history";
import { buildSystemPrompt } from "@/lib/chat/system-prompt-builder";
import { buildTurnPromptBlocks } from "@/lib/chat/turn-prompt-blocks";
import { prepareTurnCatalog } from "@/lib/chat/turn-tool-catalog";
import { loadTurnContextBlocks } from "@/lib/chat/turn-context-blocks";
import { resolveTurnModels } from "@/lib/chat/model-candidate-router";
import { collectTurnContext } from "@/lib/chat/turn-context";
import { prepareChatConversation } from "@/lib/chat/turn-conversation";
import { loadChatWorkspace } from "@/lib/chat/turn-lookup";
import { resolveChatRequest } from "@/lib/chat/turn-request";

import type { AuthContext } from "@/lib/auth";
import type { ChatRequestPayload } from "@/lib/chat/request-schema";

export async function prepareChatTurn(auth: AuthContext, data: ChatRequestPayload) {
  const input = resolveChatRequest({ data });
  const lookup = await loadChatWorkspace({ ...input, auth });
  if (lookup instanceof Response) return lookup;

  const conversation = await prepareChatConversation({ ...input, ...lookup, auth, data });
  if (conversation instanceof Response) return conversation;

  const common = { ...input, ...lookup, ...conversation };
  const context = collectTurnContext(common);
  const model = resolveTurnModels({ ...common, ...context });
  if (model instanceof Response) return model;

  const setup = { ...common, ...context, ...model };
  const contextBlocks = loadTurnContextBlocks(setup);
  const catalog = prepareTurnCatalog(setup);
  const blocks = await buildTurnPromptBlocks({ ...setup, ...contextBlocks, ...catalog });
  const { systemPrompt } = buildSystemPrompt({
    ...setup,
    ...contextBlocks,
    ...catalog,
    ...blocks,
    sessionKey: conversation.conversationId || input.localCwd || "default",
  });
  const { chatMessages } = prepareChatHistory({ ...setup, systemPrompt });
  const userContext = prepareUserContext({ ...setup, ...contextBlocks, ...catalog, chatMessages });

  const activeConversationId = conversation.conversationId;
  const checkpointOwner = activeConversationId && conversation.checkpointUserMessageId
    ? {
      conversationId: activeConversationId,
      userMessageId: conversation.checkpointUserMessageId,
      workspaceCwd: input.localCwd,
    }
    : undefined;
  return {
    ...setup,
    ...contextBlocks,
    ...catalog,
    ...blocks,
    ...userContext,
    auth,
    chatMessages,
    activeConversationId,
    activeWorkspaceId: lookup.workspaceId ?? "",
    checkpointOwner,
  };
}

export type PreparedChatTurn = Exclude<Awaited<ReturnType<typeof prepareChatTurn>>, Response>;
