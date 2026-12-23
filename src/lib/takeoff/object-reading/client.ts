import { callTakeoffApi, TAKEOFF_READ_REQUEST_TIMEOUT_MS, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS } from "@/lib/takeoff/client-http";
import { objectBookPicturesSchema, objectBookSchema, objectReadingPreviewSchema, objectReadingStatusSchema,
  type ObjectBook, type ObjectReadingCommand, type ObjectReadingLaunch, type ObjectReadingSheet } from "./contracts";

/** What opens and draws plans: a heavy sheet takes minutes the first time. */
const DRAWING_TIMEOUT_MS = 300_000;

// Each address in full: with a computed end, the selection of the CI journeys takes this file for a caller of every
// route of the takeoff.
const bookUrl = (projectId: string) => `/api/affaires/${encodeURIComponent(projectId)}/takeoff/object-book`;
const picturesUrl = (projectId: string) => `/api/affaires/${encodeURIComponent(projectId)}/takeoff/object-book/pictures`;
const readingsUrl = (projectId: string) => `/api/affaires/${encodeURIComponent(projectId)}/takeoff/object-readings`;
const readingUrl = (projectId: string, readingId: string) =>
  `/api/affaires/${encodeURIComponent(projectId)}/takeoff/object-readings/${encodeURIComponent(readingId)}`;
const readings = (projectId: string, body: object) => [readingsUrl(projectId), { method: "POST", body: JSON.stringify(body) }] as const;

export const fetchObjectBook = (projectId: string) => callTakeoffApi(bookUrl(projectId), { method: "GET", cache: "no-store" },
  objectBookSchema, "Impossible de lire le carnet : vérifiez votre connexion.", TAKEOFF_READ_REQUEST_TIMEOUT_MS);

/** Linking a kind proposes its finds again on its poste: some seconds on a sheet already read. */
export const saveObjectBook = (projectId: string, book: ObjectBook) => callTakeoffApi(bookUrl(projectId), { method: "PUT", body: JSON.stringify(book) },
  objectBookSchema, "Le carnet n’est pas enregistré : vérifiez votre connexion.", TAKEOFF_WRITE_REQUEST_TIMEOUT_MS);

export const fetchObjectBookPictures = (projectId: string) => callTakeoffApi(picturesUrl(projectId), { method: "GET", cache: "no-store" },
  objectBookPicturesSchema, "Impossible de dessiner les exemples.", DRAWING_TIMEOUT_MS);

/** The reading under way on this sheet, else the last one that ended. */
export const fetchSheetReading = (projectId: string, { sha256, page }: ObjectReadingSheet) => callTakeoffApi(
  `${readingsUrl(projectId)}?${new URLSearchParams({ sha256, page: String(page) })}`, { method: "GET", cache: "no-store" },
  objectReadingStatusSchema.nullable(), "Impossible de suivre la lecture : vérifiez votre connexion.", TAKEOFF_READ_REQUEST_TIMEOUT_MS);

/** `readingId`: of what is left of that reading. */
export const previewObjectReading = (projectId: string, at: { planFileId: string; page: number; readingId?: string }) => callTakeoffApi(...readings(projectId, { action: "preview", ...at }),
  objectReadingPreviewSchema, "Le prix n’a pas pu être calculé : réessayez.", DRAWING_TIMEOUT_MS);

/** Sent again with the same intention after a lost answer, it is the same reading. */
export const launchObjectReading = (projectId: string, launch: ObjectReadingLaunch) => callTakeoffApi(...readings(projectId, { action: "launch", ...launch }),
  objectReadingStatusSchema, "La réponse n’est pas arrivée. Réessayez : rien ne sera payé deux fois.", DRAWING_TIMEOUT_MS);

export const commandObjectReading = (projectId: string, readingId: string, command: ObjectReadingCommand) => callTakeoffApi(
  readingUrl(projectId, readingId), { method: "POST", body: JSON.stringify(command) },
  objectReadingStatusSchema, "La réponse n’est pas arrivée : réessayez.", DRAWING_TIMEOUT_MS);
