"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  BRIEF_REVIEW_FIELDS, BRIEF_REVIEW_SECTIONS, reviewedBriefSectionsSchema,
  type AffaireIntakeBriefDraft, type BriefReviewSection,
} from "@/lib/affaires/intake";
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

export function useBriefSectionReview(profileId: string | null | undefined, projectId: string, draft: AffaireIntakeBriefDraft | null) {
  const key = `brief-review:${profileId ?? ""}:${projectId}`;
  const revision = draft?.updatedAt ?? "";
  const confirmed = draft?.status === "confirme";
  const digests = useMemo(() => {
    if (!draft) return null;
    const result = {} as Record<BriefReviewSection, string>;
    for (const section of BRIEF_REVIEW_SECTIONS) {
      const sources = draft.sources.filter(source => source.blockKey === section || (section === "scope" && source.blockKey === "lots"))
        .map(source => JSON.stringify([...(source.blockKey === "lots" ? ["lots"] : []),
          source.entryIndex, source.sourceDocumentId, source.sourceFileName])).sort();
      result[section] = sha256Hex(JSON.stringify([draft[BRIEF_REVIEW_FIELDS[section]], sources,
        section === "missing_elements" ? [...(draft.resolvedPlanGapIndexes ?? [])].sort() : [],
        ...(section === "scope" ? [draft.lots] : []),
        ...(section === "scope" && draft.scopeInstruction ? [draft.scopeInstruction] : [])]));
    }
    return result;
  }, [draft]);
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
    state.key === key && digests && state.approvals[section]?.digest === digests[section]);

  function toggleReview(section: BriefReviewSection) {
    if (!digests || confirmed) return;
    const storageKey = `${key}:${section}`;
    const previous = memory.current.key === key ? memory.current.approvals : {};
    const saved = profileId ? readApproval(storageKey, previous[section]) : previous[section];
    if (saved && Date.parse(saved.revision) > Date.parse(revision)) return;
    const approval = { digest: saved?.digest === digests[section] ? null : digests[section], revision };
    if (profileId) storeApproval(storageKey, approval);
    memory.current = { key, approvals: { ...previous, [section]: approval } };
    setState(memory.current);
  }
  return { reviewedSections, toggleReview };
}
