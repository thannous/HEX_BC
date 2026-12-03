import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { coverageRequirementSummarySchema, type CoverageRequirement, type CoverageWorkspace } from "@/lib/estimates/source-coverage-contracts";
import type { CoverageProposal } from "@/lib/estimates/source-coverage-proposal";

import { SourceCoverageWorkspace } from "./SourceCoverageWorkspace";

/*
 * The requirements page already mounted, opened again by a link (the assistant card's « Arbitrer dans la revue » or
 * « Autre traitement »): the server reads the new address and hands the island a new workspace and proposal.
 */

const id = (n: number) => `8e3b0000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope = { actorId: id(7), tenantId: id(8), versionId: id(9) };
const first: CoverageRequirement = {
  id: id(1), revision: 2, technicalRevision: 0, prescription: "Calorifuge des réseaux ECS.", expectedService: "Calorifuge",
  scope: { mode: "whole_project", zoneId: null, networkId: null, dpgfLotId: null }, completeness: "partial", completenessReason: null,
  archived: false, treatment: "unresolved", validity: "unreviewed", reasons: [], lastDecision: null, citations: [], links: [], targets: [],
};
const second: CoverageRequirement = { ...first, id: id(4), prescription: "Repérage des réseaux." };
const lineFact = { kind: "line" as const, itemId: id(2), title: "Calorifuge ECS DN 50", unit: "m", quantity: 120, hours: 6, nature: null, productId: null, parentId: null };

/** The workspace the server read for an address opening `selected`: a new object at each read. */
const read = (selected: CoverageRequirement) => ({
  versionId: scope.versionId, projectId: id(10), referenceRevision: 1, activeCopyId: id(3), canWrite: true, readOnlyReason: null,
  counts: { total: 2, treatments: { unresolved: 2, priced: 0, included: 0, excluded: 0, other_lot: 0, provisional: 0 },
    validities: { unreviewed: 2, current: 0, needs_review: 0 } },
  dimensions: [], requirements: [first, second].map((requirement) => coverageRequirementSummarySchema.strip().parse(requirement)),
  nextAfterId: null, selectedRequirement: selected, history: [], nextBeforeEvent: null, receipt: null,
}) as CoverageWorkspace;
const priced = (requirement: CoverageRequirement): CoverageProposal =>
  ({ requirementId: requirement.id, treatment: "priced", target: { id: lineFact.itemId, title: lineFact.title, fact: lineFact } });
const notice = "Traitement présélectionné par le lien d’ouverture : vérifiez les faits et confirmez-le vous-même.";
const page = (workspace: CoverageWorkspace, proposal: CoverageProposal | null = null) =>
  <SourceCoverageWorkspace scope={scope} initialWorkspace={workspace} proposal={proposal} />;

const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => {
  fetchMock.mockRejectedValue(new Error("No request expected"));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

it.each([
  ["« Arbitrer dans la revue », with its proposal", priced(second), "priced"],
  ["« Autre traitement »", null, "unresolved"],
] as const)("opens another requirement the address asks on the mounted page: %s", async (_case, proposal, treatment) => {
  const { rerender } = render(page(read(first)));
  await waitFor(() => expect(screen.getByLabelText("Traitement")).toBeEnabled());
  expect(screen.getByDisplayValue(first.prescription)).toBeVisible();

  rerender(page(read(second), proposal));
  expect(await screen.findByDisplayValue(second.prescription)).toBeVisible();
  expect(screen.queryByDisplayValue(first.prescription)).not.toBeInTheDocument();
  expect(screen.getByLabelText("Traitement")).toHaveValue(treatment);
  expect(Boolean(screen.queryByText(notice))).toBe(proposal !== null);
  expect(Boolean(screen.queryByRole("region", { name: "Cible proposée" }))).toBe(proposal !== null);
  // The server read the address: the page reads nothing more, and saves or prepares nothing.
  expect(fetchMock).not.toHaveBeenCalled();
});

it("preselects the treatment and proposes the line when the address opens the same requirement again with a proposal", async () => {
  const { rerender } = render(page(read(first)));
  await waitFor(() => expect(screen.getByLabelText("Traitement")).toBeEnabled());
  expect(screen.getByLabelText("Traitement")).toHaveValue("unresolved");

  rerender(page(read(first), priced(first)));
  await waitFor(() => expect(screen.getByLabelText("Traitement")).toHaveValue("priced"));
  expect(screen.getByText(notice)).toBeVisible();
  expect(screen.getByRole("region", { name: "Cible proposée" })).toBeVisible();
  expect(fetchMock).not.toHaveBeenCalled();
});

type User = ReturnType<typeof userEvent.setup>;
it.each([
  ["a decision reason", "Motif de décision", async () => {}],
  ["a link's justification not yet linked", "Justification du lien", async (user: User) => { await user.click(screen.getByRole("button", { name: "Ajouter un lien" })); }],
  ["an edited requirement", "Prestation attendue", async (user: User) => { await user.clear(screen.getByLabelText("Prestation attendue")); }],
] as const)("asks before a link replaces %s, keeps it on « Continuer la saisie », and never saves or prepares it", async (_case, field, open) => {
  const user = userEvent.setup();
  const { rerender } = render(page(read(first)));
  await waitFor(() => expect(screen.getByLabelText("Traitement")).toBeEnabled());
  await open(user);
  await user.type(screen.getByLabelText(field), "Prévu au lot 12.");

  rerender(page(read(second), priced(second)));
  expect(await screen.findByText("La saisie contient des modifications non enregistrées.")).toBeVisible();
  expect(screen.getByDisplayValue(first.prescription)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Continuer la saisie" }));
  expect(screen.queryByText("La saisie contient des modifications non enregistrées.")).not.toBeInTheDocument();
  expect(screen.getByLabelText(field)).toHaveValue("Prévu au lot 12.");
  expect(screen.getByDisplayValue(first.prescription)).toBeVisible();

  // The link again, and this time the member gives the work up.
  rerender(page(read(second), priced(second)));
  await user.click(await screen.findByRole("button", { name: "Abandonner les modifications" }));
  expect(await screen.findByDisplayValue(second.prescription)).toBeVisible();
  expect(screen.getByLabelText("Traitement")).toHaveValue("priced");
  expect(screen.queryByDisplayValue("Prévu au lot 12.")).not.toBeInTheDocument();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("asks before a link drops a prepared decision, and sends nothing but the member's own preview request", async () => {
  const user = userEvent.setup();
  const facts = { prescription: first.prescription, expectedService: first.expectedService, scope: first.scope, completeness: "partial",
    completenessReason: null, dimensions: [], citations: [], links: [], targets: [] };
  const empty = { unresolved: [], priced: [], included: [], excluded: [], other_lot: [], provisional: [] };
  fetchMock.mockResolvedValueOnce(Response.json({ ok: true, data: { requirementId: first.id, requirementRevision: first.revision, referenceRevision: 1,
    contentRevision: 0, technicalRevision: 0, reviewedFingerprint: "b".repeat(64), facts, blockingReasons: [], treatmentBlockingReasons: empty } }));
  const { rerender } = render(page(read(first)));
  await waitFor(() => expect(screen.getByRole("button", { name: "Préparer la décision" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Préparer la décision" }));
  expect(await screen.findByRole("region", { name: "Aperçu de la décision" })).toBeVisible();

  rerender(page(read(second), priced(second)));
  expect(await screen.findByText("La saisie contient des modifications non enregistrées.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Continuer la saisie" }));
  expect(screen.getByRole("region", { name: "Aperçu de la décision" })).toBeVisible();
  expect(screen.getByDisplayValue(first.prescription)).toBeVisible();
  expect(fetchMock.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
    [`/api/estimates/${scope.versionId}/source-review/requirements/${first.id}/preview`, "GET"]]);
});

it("continues or discards edits when refreshing the same revision without saving", async () => {
  const user = userEvent.setup();
  fetchMock.mockImplementationOnce(async (input, options) => {
    expect(input).toBe(`/api/estimates/${scope.versionId}/source-review/requirements?limit=20&requirementId=${first.id}`);
    expect(options?.method).toBe("GET");
    return Response.json({ ok: true, data: read(first) });
  });
  render(page(read(first)));
  const refresh = () => screen.getByRole("button", { name: "Actualiser les exigences" });
  const prescription = () => screen.getByRole("textbox", { name: "Prescription" });
  await waitFor(() => expect(refresh()).toBeEnabled());
  await user.clear(prescription());
  await user.type(prescription(), "Projet de prescription.");
  await user.click(refresh());
  await user.click(screen.getByRole("button", { name: "Continuer la saisie" }));
  expect(prescription()).toHaveValue("Projet de prescription.");
  expect(fetchMock).not.toHaveBeenCalled();

  await user.click(refresh());
  await user.click(screen.getByRole("button", { name: "Abandonner les modifications" }));
  await waitFor(() => expect(refresh()).toBeEnabled());
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("Vérification indisponible", { exact: false })).not.toBeInTheDocument();
  expect(prescription()).toHaveValue(first.prescription);
});
