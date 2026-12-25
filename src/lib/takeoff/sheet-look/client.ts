import { z } from "zod";

import { callTakeoffApi, TAKEOFF_READ_REQUEST_TIMEOUT_MS } from "@/lib/takeoff/client-http";
import { sheetCardPreviewSchema, sheetLookViewSchema, type SheetCardLaunch } from "./contracts";

/** What opens plans: a heavy sheet takes minutes the first time. */
export const READING_TIMEOUT_MS = 300_000;

const looksUrl = (projectId: string) => `/api/affaires/${encodeURIComponent(projectId)}/takeoff/sheet-looks`;
export const asked = (url: string, body: object) => [url, { method: "POST", body: JSON.stringify(body) }] as const;

/** The last card asked of each sheet of the affaire. */
export const fetchSheetLooks = (projectId: string) => callTakeoffApi(looksUrl(projectId), { method: "GET", cache: "no-store" },
  z.array(sheetLookViewSchema), "Impossible de suivre les fiches : vérifiez votre connexion.", TAKEOFF_READ_REQUEST_TIMEOUT_MS);

export const previewSheetCards = (projectId: string, sheets: ReadonlyArray<{ planFileId: string; page: number }>) => callTakeoffApi(...asked(looksUrl(projectId), { action: "preview", sheets }),
  sheetCardPreviewSchema, "Le prix n’a pas pu être calculé : réessayez.", READING_TIMEOUT_MS);

/** Sent again with the same intention after a lost answer, it is the same card. */
export const launchSheetCard = (projectId: string, launch: SheetCardLaunch) => callTakeoffApi(...asked(looksUrl(projectId), { action: "launch", ...launch }),
  sheetLookViewSchema, "La réponse n’est pas arrivée. Réessayez : rien ne sera payé deux fois.", READING_TIMEOUT_MS);
