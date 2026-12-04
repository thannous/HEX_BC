import { z } from "zod";

import { ITEM_TEMPLATE_KEYS } from "./item-template";

const uuid = z.string().uuid();

export const itemListRecordedSchema = z.object({
  revisionId: uuid, revision: z.number().int().positive(), contentSha256: z.string().regex(/^[0-9a-f]{64}$/),
  replayed: z.boolean(),
}).strict();

export const itemTemplateKeySchema = z.enum(ITEM_TEMPLATE_KEYS);

export const itemListTemplateChoiceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("personal"), template_id: uuid, template_revision: z.number().int().positive() }).strict(),
  z.object({ kind: z.literal("company"), template_key: itemTemplateKeySchema, template_revision: z.number().int().positive() }).strict(),
]);

export const itemListTemplateRequestSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("preview"), source: itemListTemplateChoiceSchema }).strict(),
  z.object({ kind: z.literal("confirm"), review_token: z.string().max(4096).regex(/^[A-Za-z0-9_-]+\.[0-9a-f]{64}$/),
    intent_key: uuid }).strict(),
]);

export const itemListTemplatePreviewSchema = z.object({
  kind: z.literal("preview"),
  review_token: z.string(),
  expected_revision: z.number().int().nonnegative(),
  source: z.object({ kind: z.enum(["personal", "company"]), title: z.string(), version: z.number().int().positive() }).strict(),
  retained_count: z.number().int().nonnegative(),
  sections: z.array(z.object({
    title: z.string(),
    lines: z.array(z.object({
      label: z.string(), unit: z.string().nullable(), change: z.enum(["added", "retained", "unit_conflict"]),
      current_unit: z.string().nullable().optional(), current_label: z.string().optional(),
      ambiguous_match: z.literal(true).optional(),
    }).strict()),
  }).strict()),
}).strict();

export const itemListTemplateResultSchema = z.discriminatedUnion("kind", [
  itemListTemplatePreviewSchema,
  itemListRecordedSchema.extend({ kind: z.literal("recorded") }),
]);

export type ItemListTemplateChoice = z.infer<typeof itemListTemplateChoiceSchema>;
export type ItemListTemplateRequest = z.infer<typeof itemListTemplateRequestSchema>;
export type ItemListTemplatePreview = z.infer<typeof itemListTemplatePreviewSchema>;
