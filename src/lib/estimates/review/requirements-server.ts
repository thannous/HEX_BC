import "server-only";

import { AssistantToolError } from "@/lib/assistant/loop";
import type { CoverageWorkspace } from "@/lib/estimates/source-coverage-contracts";
import { readSourceCoverage } from "@/lib/estimates/source-coverage-server";
import type { Dossier } from "./before-send-documents";

const changed = "Le CCTP a changé. Relancez la revue.";
export async function requirements(version: string, signal: AbortSignal) {
  const entries: CoverageWorkspace["requirements"] = [];
  let header: CoverageWorkspace | undefined;
  let pages = 0;
  let afterId: string | undefined;
  do {
    const part = await readSourceCoverage(version, { limit: 100, afterId }, { signal });
    if (header && (part.referenceRevision !== header.referenceRevision || part.activeCopyId !== header.activeCopyId))
      throw new AssistantToolError(changed);
    header ??= part;
    entries.push(...part.requirements.filter(item => !item.archived));
    afterId = part.nextAfterId ?? undefined;
  } while (afterId && ++pages < 5);
  return { entries, partial: Boolean(afterId), copy: header.activeCopyId, revision: header.referenceRevision };
}

type Coverage = Awaited<ReturnType<typeof requirements>>;

/** Fetch citations through the same owner-checked RPC as the workspace. Its summary omits pages and links. */
export async function includeRequirements(dossier: Dossier, coverage: Coverage, versionId: string, signal: AbortSignal, local: boolean) {
  const { entries, copy, revision, partial } = coverage;
  const details = new Map<string, NonNullable<CoverageWorkspace["selectedRequirement"]>>();
  // Prefer unresolved points when the file is large. Never issue one unbounded request per prescription.
  const sorted = [...entries].sort((a, b) => Number(a.validity === "current") - Number(b.validity === "current")).slice(0, 40);
  if (local) {
    for (let i = 0; i < sorted.length; i += 4) {
      signal.throwIfAborted();
      await Promise.all(sorted.slice(i, i + 4).map(async entry => {
        const part = await readSourceCoverage(versionId, { limit: 1, requirementId: entry.id }, { signal });
        const detail = part.selectedRequirement;
        if (part.referenceRevision !== revision || part.activeCopyId !== copy || !detail || detail.id !== entry.id ||
            detail.archived || detail.revision !== entry.revision || detail.validity !== entry.validity ||
            detail.technicalRevision !== entry.technicalRevision || detail.lastDecision?.eventId !== entry.lastDecision?.eventId)
          throw new AssistantToolError(changed);
        details.set(entry.id, detail);
      }));
    }
  }
  let missing = 0;
  for (const entry of entries) {
    const detail = details.get(entry.id);
    const citation = detail?.citations.find(c => c.copyId === copy && c.canOpen);
    const targets = detail?.links.flatMap(link => link.kind !== "register" &&
      detail.targets.some(t => t.linkId === link.id && t.state === "available") ? [link.itemId] : []);
    if (!citation) missing++;
    const decided = entry.validity === "current";
    const source = ["Référence " + revision, citation && "p. " + citation.page, citation?.folio].filter(Boolean).join(" · ");
    dossier.demands.push({ kind: "CCTP", title: entry.expectedService || entry.prescription, source, targets,
      access: { exigence: entry.id, ...(citation && { page: citation.page, copie: citation.copyId }) },
      detail: [entry.prescription.slice(0, 220), decided && detail?.lastDecision?.reason.slice(0, 180)].filter(Boolean).join(" · "),
      treatment: decided && entry.treatment !== "unresolved" ? entry.treatment : undefined,
      outdated: entry.validity === "needs_review",
      uncertain: !decided || entry.treatment === "unresolved" || entry.completeness !== "complete" ||
        Boolean(detail?.targets.some(t => t.state !== "available")),
    });
  }
  dossier.revisions.push([revision, copy, entries.map(e => [e.id, e.revision, e.technicalRevision, e.validity, e.lastDecision?.eventId])]);
  if (entries.length) dossier.checks.push(entries.length + " exigences CCTP, dont " + (entries.length - missing) + " avec page accessible.");
  if (missing) dossier.notes.push(missing + " exigence(s) sans page contrôlée. Consultez la fiche de chaque exigence.");
  if (partial) dossier.notes.push("Rapprochement limité aux 500 premières exigences.");
  if (local && entries.length > details.size) dossier.notes.push("Pages et liens vérifiés sur les 40 premières exigences prioritaires.");
}
