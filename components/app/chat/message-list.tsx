"use client";

import * as React from "react";
import { MessageItem, type MessageItemProps } from "./message-item";

type MessageListProps = Omit<MessageItemProps, "msg" | "idx">;

export const MessageList = React.memo(function MessageList(props: MessageListProps) {
  const renderedMessages = React.useMemo(() => props.messages.map((msg, idx) => (
    <MessageItem key={msg.id} {...props} msg={msg} idx={idx} />
  )), [props]);
  return <>{renderedMessages}</>;
});
