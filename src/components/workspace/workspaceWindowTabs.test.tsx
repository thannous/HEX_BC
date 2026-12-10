import { act, renderHook } from "@testing-library/react";
import * as React from "react";
import { describe, expect, it } from "vitest";

import { useWorkspaceWindowTabs, type WorkspaceWindowTab } from "./workspaceWindowTabs";

const HOLD = "Indisponible pendant un geste des repères sur le plan : terminez-le ou quittez d’abord l’outil.";

// A zone of two fictional windows, « Repères du poste » and « Apport au devis », each open or not and used at a time of
// its own; « Repères » held while a gesture on the plan waits (as CountMarks holds it: only while it is open).
function useZone(waiting: boolean, reperesOffered = true) {
  const [open, setOpen] = React.useState({ reperes: false, apport: false });
  const used = React.useRef({ reperes: 0, apport: 0 });
  const clock = React.useRef(0);
  const tab = (id: "reperes" | "apport", label: string): WorkspaceWindowTab => ({
    id, label, short: label, icon: null, offered: id === "apport" || reperesOffered, open: open[id],
    set: (next) => {
      if (next) used.current[id] = ++clock.current;
      setOpen((current) => ({ ...current, [id]: next }));
    },
    usedAt: () => used.current[id], held: id === "reperes" && waiting && open.reperes ? HOLD : null,
  });
  return useWorkspaceWindowTabs([tab("reperes", "Repères du poste"), tab("apport", "Apport au devis")], true);
}

describe("useWorkspaceWindowTabs", () => {
  it("keeps a held window in front and refuses the others until the task ends", () => {
    const zone = renderHook(({ waiting }: { waiting: boolean }) => useZone(waiting), { initialProps: { waiting: false } });
    const tabOf = (id: string) => zone.result.current!.tabs.find((tab) => tab.id === id)!;
    act(() => zone.result.current!.select("reperes"));
    zone.rerender({ waiting: true });
    expect(zone.result.current!.shown).toBe("reperes");
    // « Apport au devis » asked from its tab or its rail button: refused, the gesture's window stays in front.
    act(() => zone.result.current!.select("apport"));
    act(() => zone.result.current!.toggle("apport"));
    expect(zone.result.current!.shown).toBe("reperes");
    expect(tabOf("apport").open).toBe(false);
    // Its cross refused too.
    act(() => zone.result.current!.close());
    expect(tabOf("reperes").open).toBe(true);
    // The gesture over, the other windows are shown again, one at a time.
    zone.rerender({ waiting: false });
    act(() => zone.result.current!.select("apport"));
    expect(zone.result.current!.shown).toBe("apport");
    expect(tabOf("reperes").open).toBe(false);
  });

  it("refuses nothing for a held window no longer offered, as its tab and its rail button show none", () => {
    const zone = renderHook(({ offered }: { offered: boolean }) => useZone(true, offered), { initialProps: { offered: true } });
    act(() => zone.result.current!.select("reperes"));
    expect(zone.result.current!.shown).toBe("reperes");
    // « Repères du poste » leaves the zone during the gesture (its status changed): « Apport au devis » is shown at once.
    zone.rerender({ offered: false });
    act(() => zone.result.current!.select("apport"));
    expect(zone.result.current!.shown).toBe("apport");
  });
});
