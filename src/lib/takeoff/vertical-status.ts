import { z } from "zod";
export const verticalStatus = z.object({
  item_id:z.uuid(), version_id:z.uuid(), version_number:z.int(), status:z.enum(["not_sent","sent","stale","withdrawn"]),
  sent_quantity:z.number().nullable(), quantity:z.number().nullable(), sent_unit:z.string().nullable(), line_unit:z.string().nullable(),
  unit:z.string().nullable(),
  reason:z.string().nullable(), line_id:z.uuid().nullable(), receipt_id:z.uuid().nullable(),
});
export type VerticalStatus = z.infer<typeof verticalStatus>;
