import { expect, it, vi } from "vitest";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { readTakeoffAnalysisSettings } from "./analysis-settings-server";
import { readSealedItemListItems } from "./item-list-server";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("./feature-flags", () => ({ assertTakeoffEnabled: vi.fn() }));
vi.mock("./analysis-review-preview-server", () => ({ readTakeoffAnalysisReview: vi.fn().mockResolvedValue(null) }));
vi.mock("./item-list-server", () => ({ readSealedItemListItems: vi.fn() }));

it.each(["personal", "company"] as const)("reads a mixed list from its sealed snapshot after applying a %s template", async (scope) => {
  const tenantId = "company", projectId = "affaire", revisionId = "list-r3", requestId = "analysis";
  const lists = {
    takeoff_list_revisions: { scope: { tenant_id: tenantId, project_id: projectId, id: revisionId }, data: {
      revision: 3, item_count: 3, sources: { kind: "template", templateScope: scope, title: "Atelier", version: 2, fallback: true },
    } },
    takeoff_launch_requests: { scope: { tenant_id: tenantId, project_id: projectId, id: requestId }, data: { item_list_revision_id: revisionId } },
    takeoff_jobs: { scope: { tenant_id: tenantId, project_id: projectId, launch_request_id: requestId }, data: [] },
  };
  const supabase = { from(table: keyof typeof lists) {
    const source = lists[table];
    expect(source).toBeDefined();
    const filters: Record<string, string> = {};
    function result() {
      expect(filters).toEqual(source.scope);
      return { data: source.data, error: null };
    }
    return { select() { return this; }, eq(k: string, v: string) { filters[k] = v; return this; },
      order() { return this; }, maybeSingle: result, limit: result };
  } };
  vi.mocked(requireAffaireAccess).mockResolvedValue({ context: { tenantId, supabase } } as never);
  vi.mocked(readSealedItemListItems).mockResolvedValue([
    { label: "Robinet", expectedUnit: "u", sections: [{ id: "racine", title: "Atelier" }, { id: "sanitaire", title: "Sanitaire" }],
      origin: { kind: "template", templateId: "perso-opaque", version: 2, familyId: "sanitaire" } },
    { label: "Vidange", expectedUnit: "m", sections: [{ id: "ancien", title: "Réseaux" }, { id: "sanitaire", title: "Sanitaire" }],
      origin: { kind: "template", templateId: "plomberie", version: 1, familyId: "sanitaire" } },
    { label: "Ajout à la main", expectedUnit: "m", sections: [], origin: { kind: "manual" } },
  ] as never);
  const settings = await readTakeoffAnalysisSettings(projectId, { kind: "request", id: requestId });
  expect(settings.list).toEqual({ revision: 3, itemCount: 3, source: {
    kind: "template", scope, title: "Atelier", version: 2,
    families: [
      { title: "Atelier / Sanitaire · version 2", lines: [{ label: "Robinet", unit: "u" }] },
      { title: "Réseaux / Sanitaire · version 1", lines: [{ label: "Vidange", unit: "m" }] },
      { title: "Ajout manuel", lines: [{ label: "Ajout à la main", unit: "m" }] },
    ],
  } });
  expect(readSealedItemListItems).toHaveBeenCalledWith(supabase, { tenantId, projectId, revisionId, itemCount: 3 });
});
