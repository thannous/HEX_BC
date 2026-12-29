"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  BRIEF_REVIEW_FIELDS, BRIEF_REVIEW_SECTIONS, reviewedBriefSectionsSchema,
  type AffaireIntakeBriefDraft, type BriefReviewSection,
} from "@/lib/affaires/intake";
import { decisionsPending, pendingScopeProposal } from "@/lib/affaires/brief-decisions";
import { briefLotLabels } from "@/lib/affaires/brief-lots";
import { briefDocumentRows } from "@/lib/affaires/brief-documents";
import { isDocumentUse, savedCategory, type DossierDocument } from "@/lib/affaires/document-triage";
import { sha256Hex } from "@/lib/takeoff/launch-intent-key";

type Approval = { digest: string | null; revision: string };
type Approvals = Partial<Record<BriefReviewSection, Approval>>;

function readApproval(key: string, fallback?: Approval): Approval | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (typeof value?.revision === "string" && (value.digest === null || typeof value.digest === "string")) return value;
  } catch { /* Storage may be unavailable. */ }
  return fallback;
}

function storeApproval(key: string, approval: Approval) {
  try { localStorage.setItem(key, JSON.stringify(approval)); } catch { /* The in-memory copy stays available. */ }
}

export function useBriefSectionReview(profileId: string | null | undefined, projectId: string, draft: AffaireIntakeBriefDraft | null,
  documents?: readonly DossierDocument[], projectLot?: string | null) {
  const key = `brief-review:${profileId ?? ""}:${projectId}`;
  const revision = draft?.updatedAt ?? "";
  const confirmed = draft?.status === "confirme";
  // Existing automatic drafts predate the fiche default. Preview it without changing
  // a saved decision on read or letting confirmation use a different scope.
  const [ficheLot] = briefLotLabels(projectLot ? [projectLot] : []);
  const proposedLot = ficheLot && draft?.status === "a_confirmer" && draft.updatedAt &&
    !draft.lotsEdited &&
    !documents?.some(file => !isDocumentUse(savedCategory(file)) && file.extractedMetadata.dceScopes?.length) &&
    (draft.lots.length !== 1 || draft.lots[0] !== ficheLot) ? ficheLot : undefined;
  const digests = useMemo(() => {
    if (!draft) return null;
    const result = {} as Record<BriefReviewSection, string>;
    const inventory = briefDocumentRows(draft, documents).rows.map(row =>
      JSON.stringify([row.id, row.name, row.role, row.available,
        [...row.lots].map(([label, evidence]) => [label, evidence.origin]).sort(), row.otherLots.slice().sort()])).sort();
    const proposal = pendingScopeProposal(draft);
    for (const section of BRIEF_REVIEW_SECTIONS) {
      const sources = draft.sources.filter(source => source.blockKey === section || (section === "scope" && (
        source.blockKey === "lots" || source.blockKey === "project_object" || (draft.summaryEdited && source.blockKey === "summary")
      )))
        .map(source => JSON.stringify([...(source.blockKey === section ? [] : [source.blockKey]),
          source.entryIndex, source.sourceDocumentId, source.sourceFileName])).sort();
      result[section] = sha256Hex(JSON.stringify([draft[BRIEF_REVIEW_FIELDS[section]], sources,
        section === "missing_elements" ? [...(draft.resolvedPlanGapIndexes ?? [])].sort() : [],
        ...(section === "scope" ? [draft.projectObject, draft.summaryEdited ? draft.summary : null, draft.lots, inventory] : []),
        ...(section === "scope" && draft.decisionReview ? [draft.decisionReview] : []),
        ...(section === "scope" && draft.scopeInstruction ? [draft.scopeInstruction] : []),
        ...(section === "scope" && proposal ? [proposal] : [])]));
    }
    return result;
  }, [draft, documents]);
  const memory = useRef<{ key: string; approvals: Approvals }>({ key, approvals: {} });
  const [state, setState] = useState<{ key: string; approvals: Approvals }>({ key, approvals: {} });

  useEffect(() => {
    if (!digests) return;
    function restore() {
      if (!digests) return;
      const previous = memory.current.key === key ? memory.current.approvals : {};
      const approvals: Approvals = {};
      let legacy: BriefReviewSection[] = [];
      if (profileId) {
        try {
          const saved = JSON.parse(sessionStorage.getItem(key) ?? "null");
          const parsed = reviewedBriefSectionsSchema.safeParse(saved?.sections);
          if (saved?.revision === revision && parsed.success) legacy = parsed.data;
        } catch { /* Old sessions may have no checklist. */ }
      }
      for (const section of BRIEF_REVIEW_SECTIONS) {
        const storageKey = `${key}:${section}`;
        let saved = profileId ? readApproval(storageKey, previous[section]) : previous[section];
        const newer = saved && Date.parse(saved.revision) > Date.parse(revision);
        if (!newer) {
          const digest = confirmed || (!saved && legacy.includes(section)) ? digests[section]
            : saved?.digest === digests[section] ? saved.digest : null;
          if ((saved || digest) && (digest !== saved?.digest || revision !== saved?.revision)) {
            saved = { digest, revision };
            if (profileId) storeApproval(storageKey, saved);
          }
        }
        approvals[section] = saved;
      }
      memory.current = { key, approvals };
      setState(memory.current);
    }
    restore();
    function onStorage(event: StorageEvent) {
      if (!event.key || event.key.startsWith(`${key}:`)) restore();
    }
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [key, profileId, digests, revision, confirmed]);

  const reviewedSections = BRIEF_REVIEW_SECTIONS.filter(section =>
    !(section === "scope" && (proposedLot || decisionsPending(draft))) && state.key === key && digests && state.approvals[section]?.digest === digests[section]);

  function setReviewed(sections: readonly BriefReviewSection[], approved: boolean) {
    if (!digests || confirmed || !revision || (approved && (proposedLot || decisionsPending(draft)) && sections.includes("scope"))) return false;
    const previous = memory.current.key === key ? memory.current.approvals : {};
    const approvals = { ...previous };
    // Check the entire group before writing either half of a combined review.
    for (const section of sections) {
      const saved = profileId ? readApproval(`${key}:${section}`, previous[section]) : previous[section];
      if (saved && Date.parse(saved.revision) > Date.parse(revision)) return false;
    }
    for (const section of sections) {
      const approval = { digest: approved ? digests[section] : null, revision };
      if (profileId) storeApproval(`${key}:${section}`, approval);
      approvals[section] = approval;
    }
    memory.current = { key, approvals };
    setState(memory.current);
    return true;
  }
  return { reviewedSections, setReviewed, proposedLot };
}
