import { TAKEOFF_LINK_NOTICE_PARAMS } from "./review-link";

export const TAKEOFF_JOB_FILTERS = ["version", "lot", "planSet", "status", "level", "period"] as const;

/** Explicit views keep opening the full controls, including links issued before the overview existed. */
export function isDetailedTakeoffView(search: Pick<URLSearchParams, "get" | "has" | "keys">) {
  return search.get("postes") === "mesures"
    || search.has(TAKEOFF_LINK_NOTICE_PARAMS.kind)
    || ["tab", "request", "job", "offset", "ends", ...TAKEOFF_JOB_FILTERS].some((key) => search.has(key))
    || Array.from(search.keys()).some((key) => key.startsWith("poste") && key !== "postes" && key !== "postesPage");
}
