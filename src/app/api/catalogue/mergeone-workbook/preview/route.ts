import { mergeOneWorkbookImportSchema } from "@/lib/catalogue/mergeone-workbook-contract";
import { previewMergeOneWorkbook } from "@/lib/catalogue/mergeone-workbook-import-server";
import { ok, toErrorResponse } from "@/lib/catalogue/server";

export const maxDuration = 60;

/** POST /api/catalogue/mergeone-workbook/preview: what re-importing a MergeOne workbook would change, sheet by sheet. */
export async function POST(request: Request) {
  try {
    return ok(await previewMergeOneWorkbook(mergeOneWorkbookImportSchema.parse(await request.json())));
  } catch (error) {
    return toErrorResponse(error);
  }
}
