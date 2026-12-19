"use client";

import * as React from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { encodeSpacesInFileLinks } from "./chat-helpers";

const REMARK_PLUGINS = [remarkGfm];

export const MemoizedMarkdown = React.memo(function MemoizedMarkdown({
  content,
  components,
}: {
  content: string;
  components: Components;
}) {
  const safeContent = React.useMemo(() => encodeSpacesInFileLinks(content), [content]);
  return (
    <div className="bitter-prose">
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={components}>
        {safeContent}
      </ReactMarkdown>
    </div>
  );
});
