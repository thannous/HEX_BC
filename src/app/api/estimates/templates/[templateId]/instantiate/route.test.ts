import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/estimates/templates-server", () => ({ instantiateEstimateFromTemplate: vi.fn() }));

import { POST } from "@/app/api/estimates/templates/[templateId]/instantiate/route";
import { instantiateEstimateFromTemplate } from "@/lib/estimates/templates-server";

const TEMPLATE = "00000000-0000-4000-8000-000000000001";
const PROJECT = "00000000-0000-4000-8000-000000000002";
const VERSION = "00000000-0000-4000-8000-000000000003";
const post = (body: unknown) => POST(
  new Request(`http://localhost/api/estimates/templates/${TEMPLATE}/instantiate`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }),
  { params: Promise.resolve({ templateId: TEMPLATE }) },
);

beforeEach(() => vi.clearAllMocks());

describe("POST /api/estimates/templates/{templateId}/instantiate", () => {
  it.each([{ project_name: "" }, { project_name: "   " }, { project_name: null }, { projectName: "" }])(
    "refuse %j par une erreur de validation, sans rien créer",
    async (body) => {
      const response = await post(body);

      expect(response.status).toBe(400);
      const payload = await response.json();
      expect(payload).toMatchObject({ ok: false, error: { code: "VALIDATION_ERROR", message: "Payload invalide." } });
      expect(payload.error.details.issues).toContainEqual({
        path: "project_name", message: "project_name ou project_id est requis.", code: "custom",
      });
      expect(instantiateEstimateFromTemplate).not.toHaveBeenCalled();
    },
  );

  it("crée le devis dans l'affaire existante quand le nom est vide", async () => {
    const created = { projectId: PROJECT, versionId: VERSION, redirectTo: `/dashboard/estimates/${VERSION}/edit` };
    vi.mocked(instantiateEstimateFromTemplate).mockResolvedValue(created);

    const response = await post({ projectId: PROJECT, projectName: "" });

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ ok: true, data: created });
    expect(instantiateEstimateFromTemplate).toHaveBeenCalledWith(TEMPLATE, { project_id: PROJECT, project_name: null });
  });
});
