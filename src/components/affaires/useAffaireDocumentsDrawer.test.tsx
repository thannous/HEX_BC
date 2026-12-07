import { act, render } from "@testing-library/react";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { addressOpensDocuments, useAffaireDocumentsDrawer } from "./useAffaireDocumentsDrawer";

const HUB = "/dashboard/affaires/0b9f3c2e-6a51-4d8e-9f7a-2c1d4e5f6a7b";
const probe: { drawer: ReturnType<typeof useAffaireDocumentsDrawer> | null } = { drawer: null };
function Probe({ scope, onBriefReturn }: { scope: string; onBriefReturn: () => void }) {
  const drawer = useAffaireDocumentsDrawer({ scope, onBriefReturn });
  useEffect(() => { probe.drawer = drawer; });
  return null;
}
const here = () => new URL(window.location.href);
const visit = (address: string) => window.history.replaceState(null, "", address);
/** The overview's tab as the hub writes it into the address (`selectOverviewTab`). */
const withTab = (tab: string) => { const url = here(); url.searchParams.set("tab", tab); return url; };

describe("the documents' drawer and its address", () => {
  beforeEach(() => { probe.drawer = null; visit(HUB); });

  // A piece opened from the overview names itself in the address; the hub opens the drawer again whenever its address
  // changes while it still names a piece. Dismissed, the drawer takes its link out: Activité or Versions never reopen it.
  it("takes a dismissed piece's link out of the address, the section and the tab kept, so that a tab change cannot open it again", () => {
    visit(`${HUB}?view=overview&tab=activite&intakeDocument=doc-plan#intake`);
    const entries = window.history.length;
    const { rerender } = render(<Probe scope="doc-plan:" onBriefReturn={vi.fn()} />);
    expect(addressOpensDocuments(here())).toBe(true);
    act(() => probe.drawer!.openDocuments());
    expect(probe.drawer!.open).toBe(true);

    act(() => probe.drawer!.onOpenChange(false));
    expect(probe.drawer!.open).toBe(false);
    expect(here().search).toBe("?view=overview&tab=activite");
    expect(here().hash).toBe("");
    // Replaced, not pushed: Back leaves the page as before.
    expect(window.history.length).toBe(entries);
    expect(addressOpensDocuments(withTab("versions"))).toBe(false);
    expect(addressOpensDocuments(withTab("avancement"))).toBe(false);

    // While it closes the drawer keeps the piece it showed; opened again, it shows what the address names.
    rerender(<Probe scope=":" onBriefReturn={vi.fn()} />);
    expect(probe.drawer!.scope).toBe("doc-plan:");
    act(() => probe.drawer!.openDocuments());
    expect(probe.drawer!.scope).toBe(":");
  });

  it("keeps the section a piece's link opened the drawer over when the link named none", () => {
    visit(`${HUB}?intakeDocument=doc-cctp&intakeFilter=cctp#intake`);
    render(<Probe scope="doc-cctp:cctp" onBriefReturn={vi.fn()} />);
    act(() => probe.drawer!.openDocuments());
    act(() => probe.drawer!.onOpenChange(false));
    expect(here().search).toBe("?view=overview");
    expect(addressOpensDocuments(here())).toBe(false);
  });

  it("goes back to the brief from a piece the brief opened, and to the anchor the drawer leads to", () => {
    const onBriefReturn = vi.fn();
    visit(`${HUB}?view=dossier&intakeDocument=doc-plan&briefBlock=lots&briefEntry=entry-1#intake`);
    render(<Probe scope="doc-plan:" onBriefReturn={onBriefReturn} />);
    act(() => probe.drawer!.openDocuments());
    act(() => probe.drawer!.onOpenChange(false));
    expect(onBriefReturn).toHaveBeenCalledOnce();
    expect(here().search).toBe("?view=dossier");
    expect(here().hash).toBe("#brief");

    onBriefReturn.mockClear();
    visit(`${HUB}?view=overview&intakeDocument=doc-plan#intake`);
    act(() => probe.drawer!.openDocuments());
    act(() => { probe.drawer!.closeDocuments("brief"); });
    expect(probe.drawer!.open).toBe(false);
    expect(here().search).toBe("?view=overview");
    expect(here().hash).toBe("#brief");
    expect(onBriefReturn).not.toHaveBeenCalled();
  });

  it("leaves the address alone for a drawer a button opened", () => {
    visit(`${HUB}?view=overview&tab=versions`);
    render(<Probe scope=":" onBriefReturn={vi.fn()} />);
    act(() => probe.drawer!.openDocuments());
    act(() => probe.drawer!.onOpenChange(false));
    expect(here().search).toBe("?view=overview&tab=versions");
  });
});
