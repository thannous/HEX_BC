import { COSTING_WORKBOOK_MAX_BODY_BYTES } from "@/lib/catalogue/costing-workbook-contract";
import { costingWorkbookPurchasesSchema } from "@/lib/catalogue/costing-workbook-purchases-contract";
import { importCostingWorkbookPurchases } from "@/lib/catalogue/costing-workbook-purchases-server";
import { ok, toErrorResponse } from "@/lib/http/api-response";
import { readJsonBody } from "@/lib/http/json-body";

// A few thousand rows of two sheets, the catalogue read in chunks and one transaction.
export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request, {
      maxBytes: COSTING_WORKBOOK_MAX_BODY_BYTES,
      tooLargeMessage: "Les onglets « Achats » et « Fournisseurs » sont trop volumineux pour être importés en une fois (4 Mo au plus).",
    });
    return ok(await importCostingWorkbookPurchases(costingWorkbookPurchasesSchema.parse(body)));
  } catch (error) {
    return toErrorResponse(error);
  }
}
