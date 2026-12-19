import { z } from "zod";

const attachmentSchema = z.object({
  name: z.string().trim().min(1).max(200),
  mimeType: z.string().trim().max(120).default("application/octet-stream"),
  size: z.number().nonnegative().max(30_000_000).default(0),
  kind: z.enum(["image", "file"]),
  dataUrl: z.string().max(35_000_000).optional(),
  textContent: z.string().max(150_000).optional(),
});

export const chatSchema = z
  .object({
    conversationId: z.string().uuid().optional(),
    workspaceId: z.string().uuid().optional(),
    clientRequestId: z.string().trim().max(120).optional(),
    message: z.string().trim().max(32000).default(""),
    attachments: z.array(attachmentSchema).max(6).optional(),
    modelPreset: z.string().trim().min(1).max(120).optional(),
    executionMode: z.enum(["auto", "plan"]).optional().default("auto"),
    skipAutoPlan: z.boolean().optional().default(false),
    fromQueue: z.boolean().optional().default(false),
    queueItemId: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9_-]{3,80}$/)
      .optional(),
    effort: z.enum(["low", "medium", "high", "max"]).optional(),
    localContext: z
      .object({
        enabled: z.boolean(),
        cwd: z.string().max(400).optional(),
      })
      .optional(),
  })
  .refine(
    (data) => data.message.length > 0 || (data.attachments?.length ?? 0) > 0,
    { message: "Message or attachment is required" }
  );

export type ChatRequestPayload = z.infer<typeof chatSchema>;
