import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/affaires/server", () => ({
  fetchAffaireProjectBasic: vi.fn(), fetchProjectVersionList: vi.fn(), fetchAffaireHubSummary: vi.fn(),
  fetchAffaireHubPlansSummary: vi.fn(),
}));
vi.mock("@/lib/takeoff/launch-request-server", () => ({ isTakeoffLaunchActive: vi.fn() }));
vi.mock("@/lib/takeoff/local-dispatcher", () => ({ isTakeoffPlanDispatchActive: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("@/lib/takeoff/plans", () => ({ fetchPlanSetsForProject: vi.fn() }));
// The page's parts are named, never rendered: what is checked is what this content gives them.
vi.mock("@/components/takeoff/TakeoffActivityCenter", () => ({ default: function TakeoffActivityCenter() { return null; } }));
vi.mock("@/components/takeoff/TakeoffItemListPanel", () => ({ TakeoffItemListPanel: function TakeoffItemListPanel() { return null; } }));
vi.mock("@/components/takeoff/TakeoffEarlierAnalysis", () => ({ TakeoffEarlierAnalysesPanel: () => null }));
vi.mock("@/components/takeoff/TakeoffLinkNotice", () => ({ TakeoffLinkNotice: () => null }));
vi.mock("@/components/navigation/NavigationFeedback", () => ({ NavigationLink: function NavigationLink() { return null; } }));

import {
  fetchAffaireHubPlansSummary, fetchAffaireProjectBasic, fetchProjectVersionList,
} from "@/lib/affaires/server";
import { isTakeoffLaunchActive } from "@/lib/takeoff/launch-request-server";
import { isTakeoffPlanDispatchActive } from "@/lib/takeoff/local-dispatcher";
import { fetchPlanSetsForProject } from "@/lib/takeoff/plans";

import { AffaireAddManualPosteButton } from "@/components/takeoff/AddManualPosteDialog";
import { AffaireTakeoffContent } from "./AffaireTakeoffContent";

// Fictional affaire. Once it has an estimate, the whole list of items shows only when asked for (?postes=liste); the way
// to it must not depend on the table of items, which may still load, fail or be refused.
const projectId = "7c1e0000-0000-4000-8000-000000000020";
type Props = { header: ReactNode; itemList: ReactNode };

/** Every element under a node, through children and the props that hold nodes. */
function elements(node: unknown): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [node, ...Object.values(node.props).flatMap(elements)];
}
const listLinks = (node: unknown) => elements(node).filter(({ props }) => props.children === "Liste des postes");
const manualPosteButtons = (node: unknown) => elements(node).filter(({ type }) => type === AffaireAddManualPosteButton);

async function content(query: Record<string, string>, versions: unknown[] = [{ id: "version-1" }],
  viewerRole: "admin" | "engineer" | "viewer" | "director" = "admin",
  canAddPoste?: boolean) {
  vi.mocked(fetchProjectVersionList).mockResolvedValue(versions as never);
  const element = await AffaireTakeoffContent({ projectId, tenantId: "tenant", profileId: "profile", viewerRole,
    query, launchRequestsActive: true, canAddPoste });
  return (element as ReactElement<Props>).props;
}

beforeEach(() => {
  vi.mocked(fetchAffaireProjectBasic).mockResolvedValue({ id: projectId, name: "Affaire fictive", reference: null } as never);
  vi.mocked(fetchAffaireHubPlansSummary).mockResolvedValue(null as never);
  vi.mocked(fetchPlanSetsForProject).mockResolvedValue([]);
  vi.mocked(isTakeoffLaunchActive).mockResolvedValue(true);
  vi.mocked(isTakeoffPlanDispatchActive).mockReturnValue(false as never);
});
afterEach(() => vi.resetAllMocks());

describe("the way to the list of items on the Métrés section", () => {
  it("is a link of the section once the affaire has an estimate, whatever the table of items shows", async () => {
    const { header, itemList } = await content({ tab: "jobs" });
    expect(itemList).toBeNull();
    const [link] = listLinks(header);
    expect(link.props.href).toBe(`/dashboard/affaires/${projectId}/takeoff?tab=jobs&postes=liste#postes-a-mesurer`);
  });

  it("gives way to the list itself when the address asks for it, or when the affaire has no estimate yet", async () => {
    const asked = await content({ postes: "liste" });
    expect(listLinks(asked.header)).toEqual([]);
    expect(asked.itemList).not.toBeNull();
    const first = await content({}, []);
    expect(listLinks(first.header)).toEqual([]);
    expect(first.itemList).not.toBeNull();
  });

  it("puts the affaire's review first once the list is accepted, and keeps the list in « Plus »", async () => {
    const { acceptedHeader } = await content({}) as unknown as { acceptedHeader: ReactNode };
    expect(listLinks(acceptedHeader)).toEqual([]);
    const review = elements(acceptedHeader).find(({ props }) => props.children === "Revue de l’affaire");
    expect(review?.props.href).toBe(`/dashboard/affaires/${projectId}/takeoff?revue=affaire`);
    const more = elements(acceptedHeader).find(({ props }) => "itemsHref" in props);
    expect(more?.props.itemsHref).toContain("postes=liste#postes-a-mesurer");
    expect(more?.props.links).not.toContainEqual(expect.objectContaining({ label: "Revue de l’affaire" }));
  });

  it("exposes manual poste addition in the header only for admin, owner engineer, or explicit canAddPoste", async () => {
    const admin = await content({});
    expect(manualPosteButtons(admin.header).map(({ props }) => props.projectId)).toEqual([projectId]);

    const director = await content({}, [{ id: "version-1" }], "director");
    expect(manualPosteButtons(director.header)).toEqual([]);

    const viewer = await content({}, [{ id: "version-1" }], "viewer");
    expect(manualPosteButtons(viewer.header)).toEqual([]);

    const nonOwnerEngineer = await content({}, [{ id: "version-1" }], "engineer", false);
    expect(manualPosteButtons(nonOwnerEngineer.header)).toEqual([]);

    const ownerEngineer = await content({}, [{ id: "version-1" }], "engineer", true);
    expect(manualPosteButtons(ownerEngineer.header).map(({ props }) => props.projectId)).toEqual([projectId]);
  });
});

describe("an old link that filtered on a level", () => {
  const shown = async (query: Record<string, string>) => {
    vi.mocked(fetchProjectVersionList).mockResolvedValue([{ id: "version-1" }] as never);
    const element = await AffaireTakeoffContent({ projectId, tenantId: "tenant", profileId: "profile", viewerRole: "admin",
      query, launchRequestsActive: true });
    return (element as ReactElement).type;
  };

  it("opens the same view as the page without a filter; a filter still offered opens the tracking", async () => {
    const plain = await shown({});
    expect(await shown({ level: "A" })).toBe(plain);
    expect(await shown({ status: "done" })).not.toBe(plain);
  });
});
