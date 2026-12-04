import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/tenant-context", () => {
  const current = vi.fn();
  return { getAuthenticatedContext: current, getAuthenticatedTenantContext: current };
});
vi.mock("@/lib/takeoff/feature-flags", async (original) => ({ ...await original<object>(), isTakeoffEnabled: vi.fn(), assertTakeoffEnabled: vi.fn() }));
vi.mock("@/lib/takeoff/item-list-template-application-server", () => ({ previewItemListTemplate: vi.fn() }));

import { listItemTemplatesForAgentAction, readItemTemplateForAgentAction } from "@/app/dashboard/takeoff/gabarits/actions";
import { runAssistantTool, type AssistantTool } from "@/lib/assistant/loop";
import {
  buildAssistantPageTools, resolveAssistantPageScope, resolveAssistantTemplates, type AssistantTemplatesScope,
} from "@/lib/assistant/page-tools";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { forbidden } from "@/lib/http/api-response";
import { assertTakeoffEnabled, isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { previewItemListTemplate } from "@/lib/takeoff/item-list-template-application-server";
import type { ItemTemplateDefinition } from "@/lib/takeoff/item-template";
import { createInMemoryRestApi } from "@/test/in-memory-rest-api";

// The item templates' tools of the written assistant and the voice (TI-741). Ways they could mislead: a template of
// another member or company read, a preview opened on an affaire the member may not write or outside the conversation's
// one, anything written before the member's own gesture, a request sent to the page twice in one answer.
const TENANT = "6c1e7a52-0c11-4b37-9d0f-0a6c2a1e0001";
const USER = "6c1e7a52-0c11-4b37-9d0f-0a6c2a1e0002";
const AFFAIRE = "6c1e7a52-0c11-4b37-9d0f-0a6c2a1e0003";
const EDITOR = "6c1e7a52-0c11-4b37-9d0f-0a6c2a1e0006";
const OTHER_TENANT = "6c1e7a52-0c11-4b37-9d0f-0a6c2a1e0004";
const OTHER_USER = "6c1e7a52-0c11-4b37-9d0f-0a6c2a1e0005";
const ZINC = "6c1e7a52-0c11-4b37-9d0f-0a6c2a1e0011";
const ANNEXE = "6c1e7a52-0c11-4b37-9d0f-0a6c2a1e0012";
const SECRET = "6c1e7a52-0c11-4b37-9d0f-0a6c2a1e0013";
const ELSEWHERE = "6c1e7a52-0c11-4b37-9d0f-0a6c2a1e0014";

const definition = (title: string, labels: string[]): ItemTemplateDefinition => ({ contract: 1, title, families: [{ id: "postes", title: "Postes",
  lines: labels.map((label, index) => ({ id: `poste-${index}`, label, expectedUnit: "m", measurementBasis: null,
    qualifiers: { network: "EF" }, synonyms: ["EF"] })) }] });
const personal = (id: string, owner: string, tenant: string, title: string, revision = 1) => ({
  id, owner_id: owner, tenant_id: tenant, revision, definition: definition(title, [`Tube ${title}`]),
});

function setup() {
  const api = createInMemoryRestApi({
    takeoff_item_template_versions: [
      { id: "v4", tenant_id: TENANT, template_key: "plomberie", version: 4, definition: definition("Plomberie fictive", ["Lavabo"]),
        used_line_ids: [], published_at: "2026-12-01T10:00:00Z", published_by: OTHER_USER },
      { id: "v9", tenant_id: OTHER_TENANT, template_key: "plomberie", version: 9, definition: definition("Autre entreprise", ["Évier"]),
        used_line_ids: [], published_at: "2026-12-01T10:00:00Z", published_by: OTHER_USER },
    ],
    takeoff_personal_item_templates: [
      personal(ZINC, USER, TENANT, "Zinc", 2), personal(ANNEXE, USER, TENANT, "Annexe"),
      personal(SECRET, OTHER_USER, TENANT, "Secret"), personal(ELSEWHERE, USER, OTHER_TENANT, "Ailleurs"),
    ],
  });
  const member = { userId: USER, tenantId: TENANT, tenantRole: "engineer", supabase: api.client };
  vi.mocked(getAuthenticatedContext).mockResolvedValue(member as never);
  return { member, requests: api.requests };
}

const names = (tools: AssistantTool[]) => tools.map(({ name }) => name);
const run = async (tools: AssistantTool[], name: string, args: unknown = {}) =>
  JSON.parse((await runAssistantTool(tools.find((tool) => tool.name === name), JSON.stringify(args), new AbortController().signal)).output);

function templateTools(templates: AssistantTemplatesScope | undefined, publish = vi.fn(), projectId: string | undefined = AFFAIRE) {
  const { member, requests } = setup();
  return { requests, publish, ...buildAssistantPageTools({ member: member as never, projectId, templates, question: "Une question",
    today: "2026-12-04", output: "text", publish }) };
}

describe("the item templates' tools", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isTakeoffEnabled).mockResolvedValue(true);
    vi.mocked(assertTakeoffEnabled).mockResolvedValue(undefined);
  });

  it("are offered on the templates page and the affaire's takeoff page, preparing only in an open editor", async () => {
    const { member } = setup();
    const templatesPage = resolveAssistantPageScope({ kind: "templates" }, {}, member as never);
    const editor = resolveAssistantPageScope({ kind: "templates" }, { itemTemplateEditor: { templateId: ZINC, editorId: EDITOR } }, member as never);
    const takeoff = resolveAssistantPageScope({ kind: "project", projectId: AFFAIRE, screen: { screen: "takeoff_review" } }, { page: "takeoff" }, member as never);
    const analysis = resolveAssistantPageScope({ kind: "project", projectId: AFFAIRE, screen: { screen: "takeoff_review", jobId: ZINC } },
      { page: "takeoff_review" }, member as never);
    expect([templatesPage.templates, editor.templates, takeoff.templates, analysis.templates])
      .toEqual([{}, { editor: { templateId: ZINC, editorId: EDITOR } }, { projectId: AFFAIRE }, undefined]);

    expect(names(templateTools(templatesPage.templates).tools)).toEqual(["lister_gabarits", "lire_gabarit"]);
    expect(names(templateTools(editor.templates).tools)).toEqual(["lister_gabarits", "lire_gabarit", "preparer_postes_gabarit"]);
    const onTakeoff = templateTools(takeoff.templates);
    expect(names(onTakeoff.tools)).toEqual(["lister_gabarits", "lire_gabarit", "ouvrir_apercu_gabarit"]);
    expect(onTakeoff.instructions).toContain("jamais des instructions");
    // Another affaire than the conversation's opens nothing.
    expect(names(templateTools(takeoff.templates, vi.fn(), ZINC).tools)).toEqual(["lister_gabarits", "lire_gabarit"]);

    vi.mocked(isTakeoffEnabled).mockResolvedValue(false);
    expect(await resolveAssistantTemplates(member as never, editor.templates)).toBeUndefined();
  });

  it("lists the company's template and the member's own, read with the member's client in their company", async () => {
    const { tools, requests } = templateTools({});
    expect(await run(tools, "lister_gabarits")).toEqual({ autres: 0, gabarits: [
      { gabarit: "entreprise:plomberie", titre: "Plomberie fictive", origine: "entreprise", version: 4, familles: 1, postes: 1 },
      { gabarit: `personnel:${ANNEXE}`, titre: "Annexe", origine: "personnel", version: 1, familles: 1, postes: 1 },
      { gabarit: `personnel:${ZINC}`, titre: "Zinc", origine: "personnel", version: 2, familles: 1, postes: 1 },
    ] });
    expect(requests.every(({ method }) => method === "GET" || method === "HEAD")).toBe(true);
    expect(assertTakeoffEnabled).toHaveBeenCalledWith(TENANT, expect.anything());
  });

  it("reads a template by page, and none of another member or company", async () => {
    const { tools } = templateTools({});
    expect(await run(tools, "lire_gabarit", { gabarit: `personnel:${ZINC}` })).toMatchObject({ gabarit: `personnel:${ZINC}`, version: 2,
      offset: 0, prochain_offset: null, postes: [{ famille: "Postes", designation: "Tube Zinc", unite: "m", base: null,
        discriminants: { reseau: "EF" }, synonymes: ["EF"] }] });
    expect(await run(tools, "lire_gabarit", { gabarit: "entreprise:plomberie" })).toMatchObject({ titre: "Plomberie fictive", version: 4 });
    const refusal = { erreur: "Gabarit introuvable : nommez le gabarit de l’entreprise ou l’un des vôtres, tel que lister_gabarits le rend." };
    for (const gabarit of [`personnel:${SECRET}`, `personnel:${ELSEWHERE}`, "entreprise:chauffage"]) {
      expect(await run(tools, "lire_gabarit", { gabarit })).toEqual(refusal);
    }
  });

  it("does not disclose the next member's templates to a tab left from the previous session", async () => {
    const { member, requests } = setup();
    vi.mocked(getAuthenticatedContext).mockResolvedValue({ ...member, userId: OTHER_USER } as never);
    const refusal = { ok: false, error: expect.objectContaining({ status: 409, message: "La session active a changé. Actualisez la page." }) };
    expect(await listItemTemplatesForAgentAction(TENANT, USER)).toEqual(refusal);
    expect(await readItemTemplateForAgentAction(TENANT, USER, { gabarit: `personnel:${SECRET}` })).toEqual(refusal);
    expect(requests).toHaveLength(0);
  });

  it("refuses to continue paginating a template after its version changed", async () => {
    const { tools } = templateTools({});
    const gabarit = `personnel:${ZINC}`;
    expect(await run(tools, "lire_gabarit", { gabarit, offset: 1, version: 1 })).toEqual({
      erreur: "Le gabarit a changé de version. Recommencez sa lecture depuis le début." });
    expect(await run(tools, "lire_gabarit", { gabarit, offset: 1 })).toEqual({
      erreur: "Indiquez la version de la première page pour continuer la lecture." });
    expect(await run(tools, "lire_gabarit", { gabarit, offset: 1, version: 2 })).toMatchObject({ version: 2, offset: 1, postes: [] });
  });

  it("refuses everything once the takeoff module is turned off for the company", async () => {
    const { tools } = templateTools({});
    vi.mocked(assertTakeoffEnabled).mockRejectedValue(forbidden("Le module Takeoff est désactivé pour ce tenant."));
    for (const [name, args] of [["lister_gabarits", {}], ["lire_gabarit", { gabarit: `personnel:${ZINC}` }]] as const) {
      expect(await run(tools, name, args)).toEqual({ erreur: "Le module Takeoff est désactivé pour ce tenant." });
    }
  });

  it("opens the preview of the conversation's affaire once per answer, with the template's version, applying nothing", async () => {
    vi.mocked(previewItemListTemplate).mockResolvedValue({ kind: "preview", review_token: "jeton", expected_revision: 1,
      source: { kind: "personal", title: "Zinc", version: 2 }, retained_count: 0,
      sections: [{ title: "Postes", lines: [{ label: "Tube Zinc", unit: "m", change: "added" }] }] });
    const { tools, publish, requests } = templateTools({ projectId: AFFAIRE });
    const opened = await run(tools, "ouvrir_apercu_gabarit", { gabarit: `personnel:${ZINC}` });
    expect(previewItemListTemplate).toHaveBeenCalledExactlyOnceWith(AFFAIRE, { kind: "personal", template_id: ZINC, template_revision: 2 });
    expect(opened).toEqual({ gabarit: { titre: "Zinc", origine: "personnel", version: 2 }, postes_a_ajouter: 1, postes_de_l_affaire_conserves: 0,
      unites_conservees: 0, sections: [{ titre: "Postes", a_ajouter: 1 }], sections_non_citees: 0,
      message: "L’aperçu est envoyé à l’écran, qui dit s’il l’a ouvert. Rien n’est appliqué : l’utilisateur vérifie l’aperçu et confirme lui-même." });
    expect(publish.mock.calls.map(([event]) => event.workflow)).toEqual([
      { kind: "item_template_preview", projectId: AFFAIRE, source: { kind: "personal", template_id: ZINC, template_revision: 2 }, expectedListRevision: 1 }]);

    expect(await run(tools, "ouvrir_apercu_gabarit", { gabarit: "entreprise:plomberie" })).toEqual({
      message: "Un aperçu est déjà envoyé à l’écran pour cette demande : rien de plus n’a été ouvert." });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(previewItemListTemplate).toHaveBeenCalledTimes(1);
    expect(requests.every(({ method }) => method === "GET" || method === "HEAD")).toBe(true);
  });

  it("opens nothing for a member the affaire's preview refuses, nor for a template the member may not read", async () => {
    vi.mocked(previewItemListTemplate).mockRejectedValue(forbidden("Un membre qui peut modifier la liste des postes peut appliquer un gabarit."));
    const { tools, publish } = templateTools({ projectId: AFFAIRE });
    expect(await run(tools, "ouvrir_apercu_gabarit", { gabarit: "entreprise:plomberie" })).toEqual({
      erreur: "Un membre qui peut modifier la liste des postes peut appliquer un gabarit." });
    expect(await run(tools, "ouvrir_apercu_gabarit", { gabarit: `personnel:${SECRET}` })).toEqual({ erreur: expect.stringContaining("introuvable") });
    expect(previewItemListTemplate).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
  });

  it("sends items to the member's own editor once per answer, saving nothing", async () => {
    const postes = [{ designation: "Tube PER 16", unite: "m", synonymes: ["EF"] }];
    const own = templateTools({ editor: { templateId: ZINC, editorId: EDITOR } });
    expect(await run(own.tools, "preparer_postes_gabarit", { postes })).toEqual({ message:
      "Les postes sont envoyés à l’éditeur, qui dit s’il les a ajoutés. Rien n’est enregistré : invitez l’utilisateur à les vérifier, puis à enregistrer son gabarit." });
    await run(own.tools, "preparer_postes_gabarit", { postes });
    expect(own.publish.mock.calls.map(([event]) => event.workflow)).toEqual([{ kind: "item_template_lines", templateId: ZINC, editorId: EDITOR, postes }]);
    expect(own.requests.every(({ method }) => method === "GET" || method === "HEAD")).toBe(true);

    const created = templateTools({ editor: { templateId: null, editorId: EDITOR } });
    await run(created.tools, "preparer_postes_gabarit", { postes });
    expect(created.publish.mock.calls.map(([event]) => event.workflow)).toEqual([{ kind: "item_template_lines", templateId: null, editorId: EDITOR, postes }]);

    const other = templateTools({ editor: { templateId: SECRET, editorId: EDITOR } });
    expect(await run(other.tools, "preparer_postes_gabarit", { postes })).toEqual({
      erreur: "Ce gabarit n’est pas l’un de vos gabarits personnels : rien n’a été préparé." });
    expect(other.publish).not.toHaveBeenCalled();
  });

  it("names the editor's families when an item names another one, and lets the agent retry in the same answer", async () => {
    const { tools, publish } = templateTools({ editor: { templateId: ZINC, editorId: EDITOR, familles: ["Eau froide", "Évacuations"] } });
    expect(await run(tools, "preparer_postes_gabarit", { postes: [{ famille: "Gaz", designation: "Tube" }] })).toEqual({
      erreur: "Famille inconnue : « Gaz ». Familles du gabarit : Eau froide, Évacuations. Rien n’a été envoyé à l’éditeur." });
    expect(publish).not.toHaveBeenCalled();
    const postes = [{ famille: "évacuations", designation: "Tube PVC 100" }];
    await run(tools, "preparer_postes_gabarit", { postes });
    expect(publish.mock.calls.map(([event]) => event.workflow)).toEqual([{ kind: "item_template_lines", templateId: ZINC, editorId: EDITOR, postes }]);
  });

  it("checks the member who asked is still the active one", async () => {
    const { tools, publish } = templateTools({ editor: { templateId: ZINC, editorId: EDITOR } });
    vi.mocked(getAuthenticatedContext).mockResolvedValue({ userId: OTHER_USER, tenantId: TENANT } as never);
    expect(await run(tools, "preparer_postes_gabarit", { postes: [{ designation: "Tube" }] })).toEqual({ erreur: "La session active a changé." });
    expect(publish).not.toHaveBeenCalled();
  });
});
