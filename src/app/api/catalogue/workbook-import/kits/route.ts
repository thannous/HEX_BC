import { COSTING_WORKBOOK_MAX_BODY_BYTES } from "@/lib/catalogue/costing-workbook-contract";
import { costingWorkbookKitsSchema } from "@/lib/catalogue/costing-workbook-kits-contract";
import { importCostingWorkbookKits } from "@/lib/catalogue/costing-workbook-kits-server";
import { ok, toErrorResponse } from "@/lib/http/api-response";
import { readJsonBody } from "@/lib/http/json-body";

// The confirmation creates the ouvrages one by one (an insert and a content write each): about 600 for a full workbook.
export const maxDuration = 300;

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request, {
      maxBytes: COSTING_WORKBOOK_MAX_BODY_BYTES,
      tooLargeMessage: "Les onglets « Kits » et « Kits_Lignes » sont trop volumineux pour être importés en une fois (4 Mo au plus).",
    });
    return ok(await importCostingWorkbookKits(costingWorkbookKitsSchema.parse(body)));
  } catch (error) {
    return toErrorResponse(error);
  }
}
