import { z } from "zod";

import { ESTIMATE_READINESS_CATEGORIES } from "@/lib/estimates/readiness";
import { SEND_BLOCKER_LINES_SHOWN } from "@/lib/estimates/send-blockers";

// Only the detail page asks for this view. The editor still needs the full verdict and all item ids.
export const estimateSendBlockersSchema = z.object({
  versionId: z.uuid(),
  draft: z.boolean(),
  versionUpdatedAt: z.string().min(1),
  checkedAt: z.string().min(1),
  blockers: z.array(z.object({
    key: z.string().min(1),
    category: z.enum(ESTIMATE_READINESS_CATEGORIES).optional(),
    label: z.string().min(1),
    description: z.string().min(1),
    target: z.object({
      kind: z.literal("lines"),
      lines: z.array(z.object({ id: z.uuid(), title: z.string().min(1) })).min(1).max(SEND_BLOCKER_LINES_SHOWN),
      more: z.number().int().nonnegative(),
    }).nullable(),
  })),
});

export type DisplaySendBlocker = z.infer<typeof estimateSendBlockersSchema>["blockers"][number];
