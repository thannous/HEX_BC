// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import type { ComponentProps, ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import type { PlanSearchHit } from "@/lib/takeoff/plan-search";

import type { PlanSearchPanel } from "./PlanSearchPanel";
import { usePlanSearch } from "./usePlanSearch";

const JOB = "11111111-1111-4111-8111-111111111111";
const sheet = (index: number) => ({ id: `7777777${index}-7777-4777-8777-777777777777`, plan_file_id: null, source_file_name: "Plan fictif.pdf",
  source_page: index, reading: { location: { zone: null, level: null, source: null } }, items: [] });
const sheets = [sheet(1), sheet(2)] as unknown as Parameters<typeof usePlanSearch>[0]["sheets"];
const hitOn = (sheetId: string): PlanSearchHit => ({ id: `${sheetId}:0`, sheetId, text: "EF-Arr",
  box: { x0: 10, y0: 10, x1: 40, y1: 20 }, planBox: { x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2 } } as PlanSearchHit);

function searchWith(navigationBlocked: "room" | "trace" | "surface" | null) {
  const setPageId = vi.fn();
  const setAimed = vi.fn();
  const { result } = renderHook(() => usePlanSearch({ enabled: true, jobId: JOB, planSetId: null, attested: false,
    reading: { job_id: JOB, pages: [sheets[0]] } as unknown as Parameters<typeof usePlanSearch>[0]["reading"], sheets,
    pageId: sheets[0].id, setPageId, setReading: vi.fn(), setAimed, navigationBlocked }));
  const props = (result.current.panels[0].children as ReactElement<ComponentProps<typeof PlanSearchPanel>>).props;
  return { props, setPageId, setAimed };
}

describe("usePlanSearch while the sheet shown holds work in progress", () => {
  it("keeps the sheet of a pipe trace or a surface deduction in progress, as it keeps a room's, and says why", () => {
    const traced = searchWith("trace");
    traced.props.go(hitOn(sheets[1].id));
    expect(traced.setPageId).not.toHaveBeenCalled();
    expect(traced.props.blocked).toEqual({ pageId: sheets[0].id,
      reason: "Terminez ou annulez le tracé de conduite en cours pour ouvrir un résultat sur une autre feuille." });
    // A hit on the sheet traced is still brought into view.
    traced.props.go(hitOn(sheets[0].id));
    expect(traced.setAimed).toHaveBeenCalledWith(expect.objectContaining({ pageId: sheets[0].id }));

    expect(searchWith("room").props.blocked?.reason).toBe("Terminez ou annulez la pièce en cours pour ouvrir un résultat sur une autre feuille.");
    const deducting = searchWith("surface");
    deducting.props.go(hitOn(sheets[1].id));
    expect(deducting.setPageId).not.toHaveBeenCalled();
    expect(deducting.props.blocked?.reason).toBe("Terminez ou annulez la déduction de surface en cours pour ouvrir un résultat sur une autre feuille.");
    const free = searchWith(null);
    free.props.go(hitOn(sheets[1].id));
    expect(free.setPageId).toHaveBeenCalledWith(sheets[1].id);
    expect(free.props.blocked).toBeNull();
  });
});
