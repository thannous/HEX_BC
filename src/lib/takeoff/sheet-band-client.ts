import { callTakeoffApi, TAKEOFF_READ_REQUEST_TIMEOUT_MS, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS } from "@/lib/takeoff/client-http";
import { sheetBandCommandResultSchema, sheetBandsViewSchema, type SheetBandCommand } from "@/lib/takeoff/sheet-band-contracts";

/** The screen's calls to the common band of two sheets, each answer checked against its contract. */

export type SheetBandsClient = ReturnType<typeof createSheetBandsClient>;

export function createSheetBandsClient(projectId: string) {
  const base = `/api/affaires/${encodeURIComponent(projectId)}/takeoff/sheet-bands`;
  return {
    /** The bands of the analysis of a reading, for a poste. */
    read(input: { itemId: string; jobId: string }) {
      const query = new URLSearchParams({ poste: input.itemId, lecture: input.jobId });
      return callTakeoffApi(`${base}?${query}`, { method: "GET", cache: "no-store" }, sheetBandsViewSchema,
        "Impossible de lire la bande commune des feuilles.", TAKEOFF_READ_REQUEST_TIMEOUT_MS);
    },
    /** A band confirmed, refused or cleared; two marks kept apart or joined again. */
    decide(command: SheetBandCommand) {
      return callTakeoffApi(base, { method: "POST", cache: "no-store", body: JSON.stringify(command) }, sheetBandCommandResultSchema,
        "Impossible d’enregistrer la décision sur la bande commune.", TAKEOFF_WRITE_REQUEST_TIMEOUT_MS);
    },
  };
}
