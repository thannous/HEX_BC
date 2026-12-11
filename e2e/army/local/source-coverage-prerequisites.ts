import { randomUUID } from "node:crypto";
import { expect } from "e2e";
import type {
  CoverageCitationVerification, CoverageDecisionMutation, CoverageDimensionMutation, CoverageLink,
  CoverageMutationResult, CoveragePreview, CoverageRequirementMutation, CoverageTargets, CoverageWorkspace,
} from "@/lib/estimates/source-coverage-contracts";
import { apiRequest, recordEvidence } from "../critical/fixtures";
import {
  base, clauses, coverageDimensions, coverageLinks, createRegister, createRequirementsInEditor, exportsAt, financial, openCoverage,
  prepareEstimate, requirements, retainReference, s1Counts, workspace, type Case,
} from "./source-coverage-support";

type Lines = Awaited<ReturnType<typeof prepareEstimate>>;
type Register = Awaited<ReturnType<typeof createRegister>>;
type Mutation = CoverageDimensionMutation | CoverageRequirementMutation | CoverageCitationVerification | CoverageDecisionMutation;
type Response<T> = { ok: boolean; data: T };

// Each variant uses the current application, its own project and the ordinary
// user's browser session. Never copy decisions or version IDs across tests.
async function prepareRequirements(c: Case, lines: Lines, register: Register, initial: CoverageWorkspace) {
  const root = base(c.scenario);
  const copyId = initial.activeCopyId;
  if (!copyId || !initial.canWrite) throw new Error("Missing writable CCTP reference");
  const expectedReferenceRevision = initial.referenceRevision;
  async function post(path: string, command: Mutation) {
    const result = await apiRequest<Response<CoverageMutationResult>>(c.browser, "POST", root + path, command);
    expect(result.status).toBe(201);
    expect(result.body.ok).toBe(true);
    const { receipt, currentRevision, replayed } = result.body.data;
    expect(replayed).toBe(false);
    expect(receipt.canonicalRequest.request.operationKey).toBe(command.operationKey);
    return currentRevision;
  }
  const dimensions: Record<string, string> = {};
  for (const [kind, label] of coverageDimensions) {
    const dimensionId = randomUUID();
    await post("/dimensions", { operation: "create", dimensionId, expectedRevision: 0, operationKey: randomUUID(),
      payload: { kind, label, extentNote: `Périmètre synthétique ${label}, sans inférence du lot DPGF.` } });
    dimensions[label] = dimensionId;
  }
  const target = await apiRequest<Response<CoverageTargets>>(c.browser, "GET",
    root + "/targets?kind=component&search=" + encodeURIComponent(lines.L1.title));
  expect(target.status).toBe(200);
  const candidates = target.body.data.items.find(item => item.id === lines.L1.id)?.components
    .filter(item => item.kind === "component" && item.title.includes("calorifuge"));
  const component = candidates?.[0];
  if (candidates?.length !== 1 || component?.kind !== "component") throw new Error("Expected one applied insulation component");
  expect([component.applicationId, component.snapshotId, component.quantity, component.unit]).toEqual([lines.applied.applicationId, lines.applied.snapshotId, 10, "m"]);
  const ids: Record<string, string> = {};
  for (const spec of requirements) {
    const { alias, clause, treatment } = spec;
    const links = coverageLinks(alias, lines, register).map(({ kind, id }): CoverageLink => {
      const link = { id: randomUUID(), justification: `Recette ${alias} : cible réelle revue dans son périmètre explicite.` };
      if (kind === "register") return { ...link, kind, registerEntryId: id };
      if (kind === "line") return { ...link, kind, itemId: id };
      return { ...link, kind, itemId: id, applicationId: component.applicationId, snapshotId: component.snapshotId, componentId: component.componentId };
    });
    const requirementId = randomUUID(), citationId = randomUUID();
    ids[alias] = requirementId;
    const zoneA = spec.zone === "A";
    const complete = treatment === "priced" || treatment === "included";
    const revision = await post("", { operation: "create", requirementId, expectedReferenceRevision, expectedRevision: 0,
      operationKey: randomUUID(), payload: {
        prescription: `${alias} ${spec.name}`, expectedService: clauses[clause],
        scope: { mode: "specified", zoneId: dimensions[zoneA ? "Zone A — chaufferie" : "Zone B — étage"],
          networkId: dimensions[zoneA ? "CH-A" : "ECS-B"], dpgfLotId: zoneA ? c.scenario.sectionA : c.scenario.sectionB },
        completeness: complete ? "complete" : "partial", completenessReason: complete ? `Recette ${alias} : toute la prestation a été explicitement examinée avec ses cibles.` : null,
        citations: [{ id: citationId, copyId, excerpt: clauses[clause], page: clause < 3 ? 2 : 3, folio: clause < 3 ? "CVC-10" : "CVC-11" }],
        links,
      } });
    await post(`/${requirementId}/citations/verify`, { requirementId, citationId, expectedReferenceRevision,
      expectedRequirementRevision: revision, reviewedSha256: c.fixture.corpus.A.sha256, operationKey: randomUUID() });
    if (treatment === "unresolved") continue;
    const result = await apiRequest<Response<CoveragePreview>>(c.browser, "GET", `${root}/${requirementId}/preview`);
    expect(result.status).toBe(200);
    const preview = result.body.data;
    expect([...preview.blockingReasons, ...preview.treatmentBlockingReasons[treatment]]).toEqual([]);
    await post(`/${requirementId}/decisions`, { requirementId, expectedReferenceRevision,
      expectedRequirementRevision: preview.requirementRevision, expectedContentRevision: preview.contentRevision,
      reviewedFingerprint: preview.reviewedFingerprint, operationKey: randomUUID(),
      decision: { treatment, reason: `Recette synthétique ${alias} ${spec.name} : éléments explicitement examinés.`,
        completeness: complete ? "complete" : "partial", otherLot: treatment === "other_lot" ? "Électricité" : null,
        uncertainty: treatment === "provisional" ? "Détail et accès à confirmer" : null } });
  }
  return ids;
}

export async function establishS1(c: Case) {
  const lines = await prepareEstimate(c);
  await exportsAt(c, "s0");
  const register = await createRegister(c);
  await retainReference(c, "A");
  await openCoverage(c);
  const initial = await workspace(c);
  expect(initial.counts.total).toBe(0);
  // The nominal journey and the standalone qualification exercise the full
  // editor. Only the repeated prerequisite of owned Calc variants uses HTTP.
  const editor = process.env.E2E_CALC_V3_OWNED_STACK !== "1" || c.scenario === c.fixture.scenarios.nominal;
  const ids = editor ? await createRequirementsInEditor(c, lines, register) : await prepareRequirements(c, lines, register, initial);
  await c.browser.reload();
  const state = await workspace(c);
  expect([state.versionId, state.projectId]).toEqual([c.scenario.versionId, c.scenario.projectId]);
  expect(state.counts).toEqual(s1Counts);
  for (const { alias, treatment } of requirements) {
    const entry = state.requirements.find(item => item.id === ids[alias]);
    expect([entry?.treatment, entry?.validity]).toEqual([treatment, alias === "E2" ? "unreviewed" : "current"]);
  }
  await recordEvidence(c.army, "s1-eight-requirements", state);
  await financial(c, "s1-finances");
  return { ids, lines, register, state };
}
