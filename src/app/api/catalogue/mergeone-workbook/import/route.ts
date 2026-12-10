import { mergeOneWorkbookImportSchema } from "@/lib/catalogue/mergeone-workbook-contract";
import { importMergeOneWorkbook } from "@/lib/catalogue/mergeone-workbook-import-server";
import { ok, toErrorResponse } from "@/lib/catalogue/server";

export const maxDuration = 60;

/** POST /api/catalogue/mergeone-workbook/import: applies a previewed MergeOne workbook as one undoable import. */
export async function POST(request: Request) {
  try {
    return ok(await importMergeOneWorkbook(mergeOneWorkbookImportSchema.parse(await request.json())), 201);
  } catch (error) {
    return toErrorResponse(error);
  }
}
