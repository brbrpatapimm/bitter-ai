import * as React from "react";
import type { ConversationData, MessageData } from "@/lib/types";

interface ConversationsStateOptions {
  initialConversations: ConversationData[];
}

export function useConversationsState({
  initialConversations,
}: ConversationsStateOptions) {
  const [conversations, setConversations] =
    React.useState<ConversationData[]>(initialConversations);
  const [activeConversationId, setActiveConversationId] = React.useState<string | null>(
    null
  );

  const [messages, setMessages] = React.useState<MessageData[]>([]);

  const activeConversationIdRef = React.useRef<string | null>(activeConversationId);

  React.useEffect(() => {
    activeConversationIdRef.current = activeConversationId;
  }, [activeConversationId]);

  const activeConversation =
    conversations.find((c) => c.id === activeConversationId) ?? null;

  return {
    conversations,
    setConversations,
    activeConversationId,
    setActiveConversationId,
    messages,
    setMessages,
    activeConversationIdRef,
    activeConversation,
  };
}
