"use server";

import { z } from "zod";
import type { HistoryResult } from "@/lib/estimates/review/sales-history";
import { checkCurrent, pastSales, saleRequest, saleTarget } from "@/lib/estimates/sale-references/server";

const request = saleRequest.extend({ status: z.enum(["sent", "accepted"]) });

// No caller-supplied product signature, source versions or prices. Re-authorize the requested draft
// and every candidate. The assistant and WebMCP review routes never invoke this action.
export async function readStudySales(raw: unknown): Promise<HistoryResult | null> {
  const input = request.safeParse(raw);
  if (!input.success) return null;
  try {
    const context = await saleTarget(input.data);
    if (!context) return null;
    if (!context.target) return { comparable: false, references: [], partial: false };
    const { references, partial } = await pastSales(context, context.target, [input.data.status]);
    await checkCurrent(context);
    return { comparable: true, references: references.map(({ project, version, date, number, cents, quantity, lineId, occurrences }) =>
      ({ project, version, date, number, cents, quantity, lineId, occurrences })), partial };
  } catch {
    return null;
  }
}
