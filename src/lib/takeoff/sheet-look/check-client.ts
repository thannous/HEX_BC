import { z } from "zod";

import { callTakeoffApi } from "@/lib/takeoff/client-http";
import { drawingCheckLaunchedSchema, drawingCheckPreviewSchema, drawingCheckViewSchema, type DrawingCheckLaunch } from "./check-contracts";
import { asked, READING_TIMEOUT_MS } from "./client";

/** The rights are checked line by line: a dozen seconds for the largest takeoffs, and a check that was paid must be read there too. */
const CHECKS_TIMEOUT_MS = 60_000;

const checksUrl = (jobId: string) => `/api/takeoff/jobs/${encodeURIComponent(jobId)}/drawing-checks`;

/** The last check of each sheet of the takeoff, with what it still says today. */
export const fetchDrawingChecks = (jobId: string) => callTakeoffApi(checksUrl(jobId), { method: "GET", cache: "no-store" },
  z.array(drawingCheckViewSchema), "Impossible de suivre le contrôle : vérifiez votre connexion.", CHECKS_TIMEOUT_MS);

export const previewDrawingCheck = (jobId: string, vectorPageId: string) => callTakeoffApi(...asked(checksUrl(jobId), { action: "preview", vectorPageId }),
  drawingCheckPreviewSchema, "Le prix n’a pas pu être calculé : réessayez.", READING_TIMEOUT_MS);

/** Sent again with the same intention after a lost answer, it is the same check. */
export const launchDrawingCheck = (jobId: string, launch: DrawingCheckLaunch) => callTakeoffApi(...asked(checksUrl(jobId), { action: "launch", ...launch }),
  drawingCheckLaunchedSchema, "La réponse n’est pas arrivée. Réessayez : rien ne sera payé deux fois.", READING_TIMEOUT_MS);
