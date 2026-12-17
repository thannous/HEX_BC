"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { readBeforeSendReview } from "@/app/dashboard/_actions/estimate-review";
import type { BeforeSendDetails, ReviewGroup } from "@/lib/estimates/review/before-send-summary";
import type { Card, Report } from "@/lib/estimates/review/contract";
import { readNote, saveNote, studyDecision, studyScope } from "./study-notes";
import { sameEstimateVersionToken } from "@/lib/estimates/version-token";

export type ReviewSession = {
  owner: { userId: string; tenantId: string };
  projectId: string; versionId: string; token: string | null; open: boolean;
};

export type Decision = { kind: "exception" | "later"; note: string; date?: string };
export type Result = {
  report: Report; decisions: Record<number, Decision>; details?: BeforeSendDetails;
  group: ReviewGroup; cards: Map<number, Card>; requestedReference?: string;
};
type Read = "point" | "verify" | "refresh" | "more" | "group";

// A jump to the last group must not fetch every intervening page or renumber local decisions.
function visible(result: Result) {
  const { start, count } = result.details?.groups[result.group] ?? { start: 0, count: result.report.total };
  const rows = [];
  let index = start;
  while (index < start + count && result.cards.has(index)) {
    rows.push({ card: result.cards.get(index)!, index });
    index++;
  }
  return { rows, count, next: rows.length < count ? index : null };
}

/** One instance per member, project and version. Only a fresh, identical report can reuse a decision. */
export function useBeforeSendReview({ open, token, projectId, versionId, owner }: ReviewSession) {
  const [result, setResult] = useState<Result>();
  const [storageError, setStorageError] = useState(false);
  const scope = studyScope({ open, token, projectId, versionId, owner });
  const [error, setError] = useState("");
  const [changed, setChanged] = useState(false);
  const [verified, setVerified] = useState(false);
  if (!open && verified) setVerified(false);
  const [loading, setLoading] = useState<Read>();
  const request = useRef<AbortController | null>(null);
  const reference = useRef<string | undefined>(undefined);
  const previous = result?.report;
  const stale = !token ? "Enregistrez les modifications avant d’actualiser la revue."
    : previous && !sameEstimateVersionToken(previous.revision, token) ? "Le devis a changé. La revue est à actualiser."
    : changed ? "Les pièces ou les données de calcul ont changé. La revue est à actualiser." : "";

  async function read(mode: Read, options?: { point?: number; group?: ReviewGroup; dpgfReference?: string }) {
    if (!token || !open || request.current || (mode !== "refresh" && stale)) return;
    const group = options?.group ?? result?.group ?? "overview";
    const start = mode === "point" ? options?.point : mode === "more" && result ? visible(result).next :
      mode === "group" ? result?.details?.groups[group].start : 0;
    if (start == null) return;
    if (mode === "group" && result?.cards.has(start)) {
      setResult({ ...result, group });
      return;
    }
    const dpgfReference = options?.dpgfReference ?? reference.current;
    // A return to this tab must resume the member's choice, even if the request was interrupted.
    const switching = dpgfReference !== result?.requestedReference;
    reference.current = dpgfReference;
    if (switching) setVerified(false);
    const controller = new AbortController();
    request.current = controller;
    setLoading(mode);
    setError("");
    try {
      const response = await readBeforeSendReview({ projectId, versionId, token, owner,
        ...(dpgfReference && { dpgfReference }),
        query: { theme: "avant_envoi", ...(start && previous && { empreinte: previous.empreinte, debut: start }) } });
      if (controller.signal.aborted) return;
      if ("erreur" in response) {
        setError(response.erreur);
        setVerified(false);
        return;
      }
      const next = response.report;
      if (next.theme !== "avant_envoi" || !next.bilan || next.version !== versionId || !sameEstimateVersionToken(next.revision, token)) {
        setError("La version affichée a changé. Rechargez le devis.");
        setVerified(false);
        return;
      }
      if (previous && previous.empreinte !== next.empreinte && mode !== "refresh" && !switching) {
        setChanged(true);
        return;
      }
      setChanged(false);
      setVerified(true);
      const same = !switching && previous?.empreinte === next.empreinte;
      const cards = new Map(same ? result?.cards : undefined);
      next.observations.forEach((card, i) => cards.set(start + i, card));
      const keys = response.details?.study?.cards;
      const decisions: Result["decisions"] = same && result ? { ...result.decisions } : {};
      if (keys) for (const i of keys.keys()) {
        if (decisions[i] || !keys[i]) continue;
        const saved = readNote(scope + "/decision/" + keys[i], studyDecision);
        if (saved) decisions[i] = saved;
      }
      setResult({ report: next, details: response.details, cards, requestedReference: dpgfReference,
        group: same ? group : "overview", decisions });
    } catch {
      if (!controller.signal.aborted) {
        setVerified(false);
        setError("Lecture interrompue. Relancez la revue.");
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setLoading(undefined);
      }
    }
  }

  // Recheck the documents even if the quote token did not move, for instance on return from a source tab.
  const verify = useEffectEvent(() => {
    if (stale && !request.current) setLoading(undefined);
    else void read("verify");
  });
  useEffect(() => {
    if (!open || !token) return;
    let active = true;
    const check = () => { if (active && !document.hidden) verify(); };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onReturn = () => {
      // Discard any answer that started before the other tab's changes. A focus event
      // and the tab becoming visible commonly arrive together, so check only once.
      setVerified(false);
      request.current?.abort();
      request.current = null;
      clearTimeout(timer);
      if (!document.hidden) timer = setTimeout(check, 0);
    };
    queueMicrotask(check);
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
      request.current?.abort();
      request.current = null;
    };
  }, [open, token, projectId, versionId, owner.userId, owner.tenantId]);

  function decide(index: number, decision?: Decision) {
    if (stale || loading || error) return;
    const key = result?.details?.study?.cards[index];
    const dated = decision ? { ...decision, date: new Date().toISOString() } : undefined;
    if (key && !saveNote(scope + "/decision/" + key, dated)) setStorageError(true);
    setResult(current => {
      if (!current) return current;
      const decisions = { ...current.decisions };
      if (dated) decisions[index] = dated;
      else delete decisions[index];
      return { ...current, decisions };
    });
  }

  return { result: verified && result ? { ...result, ...visible(result) } : undefined, stale, error, loading, read, decide, storageError };
}
