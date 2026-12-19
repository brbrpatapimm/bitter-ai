import { describe, expect, it } from "vitest";
import { chatSchema } from "@/lib/chat/request-schema";

describe("chat request schema", () => {
  it("normalizes input and supplies the execution defaults", () => {
    expect(chatSchema.parse({ message: "  hello  ", clientRequestId: " request " }))
      .toMatchObject({
        message: "hello",
        clientRequestId: "request",
        executionMode: "auto",
        skipAutoPlan: false,
        fromQueue: false,
      });
  });

  it("accepts attachment-only requests while rejecting empty input", () => {
    expect(chatSchema.parse({ attachments: [{ name: " note.txt ", kind: "file" }] }))
      .toMatchObject({
        message: "",
        attachments: [{ name: "note.txt", kind: "file", mimeType: "application/octet-stream", size: 0 }],
      });
    expect(chatSchema.safeParse({ message: "   " }).success).toBe(false);
  });

  it("rejects invalid identifiers and oversized prompts", () => {
    expect(chatSchema.safeParse({ message: "hello", conversationId: "wrong" }).success).toBe(false);
    expect(chatSchema.safeParse({ message: "hello", queueItemId: "../item" }).success).toBe(false);
    expect(chatSchema.safeParse({ message: "x".repeat(32_001) }).success).toBe(false);
  });
});
