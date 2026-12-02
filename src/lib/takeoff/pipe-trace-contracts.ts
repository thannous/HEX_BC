import { z } from "zod";
import { NETWORK_CODES } from "@/lib/takeoff/trade-keys";

export const PIPE_TRACE_LIMITS = { receipts: 32, segments: 1024, choices: 128 } as const;
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const key = z.string().min(1).max(300);
const choices = z.record(key, key);
export const pipeTraceCommandSchema = z.strictObject({
  intent: z.uuid(),
  source_sha256: hash,
  revision: hash,
  seed_id: key,
  choices,
  reason: z.string().trim().min(1).max(500),
});
export const pipeTraceSheetSchema = z.strictObject({
  name: z.string(),
  index: z.string().nullable(),
  source_sha256: hash,
  revision: hash,
  requires_reread: z.boolean().optional(),
  retained: z.boolean(),
  scale_usable: z.boolean(),
  can_validate: z.boolean(),
});
const segment = z.strictObject({
  id: key,
  itemId: z.uuid(),
  segmentIndex: z.number().int().nonnegative(),
  segment_m: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  network: z.enum(NETWORK_CODES),
  material: z.string().nullable(),
  dn: z.number().nullable(),
});
export const pipeTraceReceiptSchema = z.strictObject({
  id: z.uuid(),
  page_id: z.uuid(),
  plan_file_id: z.uuid(),
  source_page: z.number().int().positive(),
  source_name: z.string(),
  scale: z.strictObject({ status: z.enum(["verified", "calibrated"]), denominator: z.number().positive(), zone: z.string().max(120).optional() }),
  source_index: z.string().nullable(),
  source_sha256: hash,
  revision: hash,
  created_at: z.string(),
  created_by: z.uuid(),
  reason: z.string(),
  network: z.enum(NETWORK_CODES),
  length_m: z.number().positive(),
  segments: z.array(segment).min(1).max(PIPE_TRACE_LIMITS.segments),
  seed_id: key,
  choices,
});
export const pipeTraceHistorySchema = z.strictObject({
  next_cursor: z.uuid().nullable(),
  receipts: z.array(pipeTraceReceiptSchema).max(PIPE_TRACE_LIMITS.receipts),
});
export const pipeTraceValidationSchema = z.strictObject({ receipt: pipeTraceReceiptSchema });
export type PipeTraceSheet = z.infer<typeof pipeTraceSheetSchema>;
export type PipeTraceCommand = z.infer<typeof pipeTraceCommandSchema>;
export type PipeTraceReceipt = z.infer<typeof pipeTraceReceiptSchema>;
