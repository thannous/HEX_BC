import { mergeOneExportRequestFromSearchParams } from "@/lib/catalogue/mergeone-workbook-contract";
import { buildMergeOneWorkbookFile } from "@/lib/catalogue/mergeone-workbook-export-server";
import { MERGEONE_WORKBOOK_CONTENT_TYPE } from "@/lib/catalogue/mergeone-workbook-write";
import { toErrorResponse } from "@/lib/http/api-response";

// Up to 5 000 rows read 100 at a time, then written.
export const maxDuration = 60;

/**
 * GET /api/catalogue/mergeone-workbook?scope=articles|tariffs|kits|template: the MergeOne workbook of a page's list,
 * filtered with the page's own query parameters, or the empty template.
 */
export async function GET(request: Request) {
  try {
    const exportRequest = mergeOneExportRequestFromSearchParams(new URL(request.url).searchParams);
    const { bytes, fileName } = await buildMergeOneWorkbookFile(exportRequest);
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "Content-Type": MERGEONE_WORKBOOK_CONTENT_TYPE,
        "Content-Disposition": `attachment; filename="${fileName}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}
