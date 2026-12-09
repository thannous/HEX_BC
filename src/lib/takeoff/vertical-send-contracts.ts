import { z } from "zod";

const choice = z.strictObject({
  item_id: z.uuid(), action: z.enum(["set", "withdraw"]), keep: z.boolean().optional(),
  recompose: z.boolean().optional(), reattach: z.boolean().optional(), accept_gap: z.boolean().optional(),
});
export type VerticalSendChoice = z.infer<typeof choice>;
const choices = z.array(choice).max(1200).refine(rows => new Set(rows.map(row => row.item_id.toLowerCase())).size === rows.length);
export const verticalPreviewRequest = z.strictObject({ version_id: z.uuid().optional(), choices });
export const verticalAmounts = z.object({
  before: z.int(), after: z.int(), lines: z.record(z.uuid(), z.tuple([z.int(), z.int()])),
});
export const verticalConfirmRequest = z.strictObject({
  version_id: z.uuid(), choices, digest: z.string().regex(/^[0-9a-f]{64}$/), request_id: z.uuid(), amounts: verticalAmounts,
});
export type VerticalConfirmRequest = z.infer<typeof verticalConfirmRequest>;

export const verticalSource = z.object({
  id: z.uuid(), revision: z.int(), quantity: z.number(), unit: z.string(), active: z.boolean(),
  measure: z.enum(["length","slabs"]), scope_kind: z.enum(["shaft","outside","all"]),
  shaft_number: z.int().nullable(), shaft_label: z.string().nullable(), verticals_count: z.int(), left_out_count: z.int(),
  lines: z.array(z.object({ nature: z.string(), material: z.string().nullable(), diameter: z.string().nullable() })),
  marks: z.array(z.object({ id: z.uuid(), name: z.string(), counted: z.boolean() })).nullable().optional(),
});
const verticalUsage = z.enum(["achat", "utilisée", "chiffrée ou modifiée"]).nullable();

export const verticalPreviewLine = z.object({
  usage: verticalUsage, line_unit: z.string().nullable().optional(),
  item_id: z.uuid(), label: z.string(), status: z.enum(["not_sent","sent","stale","withdrawn"]), selected: z.boolean(),
  receipt_id: z.uuid().nullable(), reason: z.string().nullable(), action: z.enum(["set","withdraw","keep","delete","detach"]),
  estimate_item_id: z.uuid().nullable(), title: z.string().nullable(), unit: z.string().nullable(),
  source: verticalSource.nullable(), previous: z.object({ quantity: z.number(), selection: verticalSource }).nullable(),
  plan_quantity: z.number(), reference: z.number().nullable(), gap: z.number().nullable(), review_gap: z.boolean(),
  expected_quantity: z.number().nullable(), quantity_before: z.number().nullable(), quantity_after: z.number().nullable(),
  sections: z.array(z.object({ key: z.string(), title: z.string() })), ht_before: z.int(),
});
export type VerticalPreviewLine = z.infer<typeof verticalPreviewLine>;
export const verticalPreviewResponse = z.object({
  versions: z.array(z.object({ id: z.uuid(), label: z.string(), currency: z.string() })),
  version_id: z.uuid().nullable(), lines: z.array(verticalPreviewLine), digest: z.string().nullable(),
  amounts: verticalAmounts.nullable(),
});
export type VerticalPreview = z.infer<typeof verticalPreviewResponse>;
export const verticalReceipt = z.object({
  receipt_id: z.uuid(), version_id: z.uuid(), replayed: z.boolean(), currency: z.string().optional(), amounts: verticalAmounts,
  lines: z.array(z.object({ item_id: z.uuid(), label: z.string().optional(), line_unit: z.string().nullable().optional(), target_id: z.uuid(), estimate_item_id: z.uuid().nullable(),
    action: verticalPreviewLine.shape.action, usage: verticalUsage, old_part_id: z.uuid().nullable(), new_part_id: z.uuid().nullable(),
    quantity_before: z.number().nullable(), quantity_after: z.number().nullable(), ht_before: z.int(), ht_after: z.int() })),
});
export const verticalStatusLabels = {
  not_sent: "Pas encore au devis", sent: "Au devis", stale: "À renvoyer", withdrawn: "Retirée du devis",
} as const;
