import { createClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";
import { withSupabaseReadClient } from "@/lib/supabase/read-scope";
import type { Database } from "@/types/database";
import { GET } from "./route";

const current = "17000000-0000-4000-8000-000000000001";
const previous = "17000000-0000-4000-8000-000000000002";
const project = "17000000-0000-4000-8000-000000000003";
const tenant = "17000000-0000-4000-8000-000000000004";

vi.mock("@/lib/estimates/pdf-generator", () => ({}));
vi.mock("@/lib/estimates/version-read-server", () => ({
  getEstimateVersionDetails: async (id: string) => {
    if (id !== current && id !== previous) throw new Error("Version inconnue");
    return { version: { id, version_number: id === current ? 5 : 3, project_id: project, tenant_id: tenant, currency: "EUR", title: null } };
  },
}));
vi.mock("@/lib/estimates/changelog", () => ({
  getOrBuildEstimateChangelog: async () => ({ changelog: { sections: [] } }),
}));

it("cherche le prédécesseur dans l’affaire et le tenant de la version affichée, même avec un trou de numérotation", async () => {
  let matches = [{ id: previous }];
  const client = createClient<Database>("http://localhost:54321", "fixture", {
    global: { fetch: async (input, init) => {
      const url = new URL(String(input));
      expect(init?.method).toBe("GET");
      expect(url.pathname).toBe("/rest/v1/estimate_versions");
      expect(Object.fromEntries(url.searchParams)).toEqual({ select: "id", tenant_id: "eq." + tenant,
        project_id: "eq." + project, version_number: "lt.5", order: "version_number.desc", limit: "1" });
      return Response.json(matches);
    } },
  });
  const read = () => withSupabaseReadClient(client, () => GET(
    new Request("http://localhost/api/estimates/" + current + "/changelog"), { params: Promise.resolve({ versionId: current }) },
  ));
  expect(await (await read()).json()).toMatchObject({ data: { previousVersionId: previous, previousVersionLabel: "V3", currentVersionId: current } });
  matches = [];
  expect((await read()).status).toBe(404);
});
