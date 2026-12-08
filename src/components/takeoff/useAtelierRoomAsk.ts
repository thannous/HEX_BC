import { useCallback, useEffect, useState } from "react";

import { ATELIER_TOOL_PARAM, atelierProofKey, readAtelierRoomAsk } from "@/lib/takeoff/atelier-proof";

/**
 * « Mesurer une pièce » asked for by the workshop's address (the shortcut of the poste's screen): read once, for the
 * sheet the address names, then the address forgets it, so a reload or the way back never arms the tool again. The
 * viewer arms the tool when the sheet allows, or drops the ask (`settle`); another sheet shown meanwhile ends it.
 */
export function useAtelierRoomAsk(params: Pick<URLSearchParams, "get" | "has" | "toString">) {
  const [ask, setAsk] = useState(() => readAtelierRoomAsk(new URLSearchParams(params.toString())));
  const shown = atelierProofKey(new URLSearchParams(params.toString()));
  if (ask !== null && ask !== shown) setAsk(null);
  const settle = useCallback(() => setAsk(null), []);
  useEffect(() => {
    if (!params.has(ATELIER_TOOL_PARAM)) return;
    const next = new URLSearchParams(params.toString());
    next.delete(ATELIER_TOOL_PARAM);
    window.history.replaceState(null, "", `?${next}${window.location.hash}`);
  }, [params]);
  return { asked: ask !== null, settle };
}
