import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { useAtelierRoomAsk } from "@/components/takeoff/useAtelierRoomAsk";

// The room measure asked for by the workshop's address. Ways it could mislead:
// - the tool armed again by a reload, the way back or another sheet opened later;
// - the rest of the address (the proof shown, the way back to the posts) lost with the ask.
const PATH = "/dashboard/affaires/p1/takeoff";
const PROOF = "revue=affaire&depuisPostes=i1&ligne=i1&lecture=a1&feuille=2";
const at = (search: string) => new URLSearchParams(search);

beforeEach(() => { window.history.replaceState(null, "", `${PATH}?${PROOF}&outil=piece#plan`); });

describe("useAtelierRoomAsk", () => {
  it("reads the ask once, then the address forgets it and keeps the rest", () => {
    const { result, rerender } = renderHook(({ search }) => useAtelierRoomAsk(at(search)), { initialProps: { search: `${PROOF}&outil=piece` } });
    expect(result.current.asked).toBe(true);
    expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe(`${PATH}?${PROOF}#plan`);
    // The address as the router then gives it: the ask stands until the viewer settles it.
    rerender({ search: PROOF });
    expect(result.current.asked).toBe(true);
    act(() => result.current.settle());
    expect(result.current.asked).toBe(false);
    // A reload of the address kept: nothing is asked any more.
    const reloaded = renderHook(() => useAtelierRoomAsk(at(window.location.search)));
    expect(reloaded.result.current.asked).toBe(false);
  });

  it("ends the ask when another sheet is shown before the tool could be armed", () => {
    const { result, rerender } = renderHook(({ search }) => useAtelierRoomAsk(at(search)), { initialProps: { search: `${PROOF}&outil=piece` } });
    rerender({ search: PROOF.replace("feuille=2", "feuille=3") });
    expect(result.current.asked).toBe(false);
    rerender({ search: PROOF });
    expect(result.current.asked).toBe(false);
  });

  it("asks for nothing on an address without the tool, or with another one", () => {
    expect(renderHook(() => useAtelierRoomAsk(at(PROOF))).result.current.asked).toBe(false);
    expect(renderHook(() => useAtelierRoomAsk(at(`${PROOF}&outil=longueur`))).result.current.asked).toBe(false);
    expect(window.location.search).toBe(`?${PROOF}`);
  });
});
