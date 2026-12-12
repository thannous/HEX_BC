"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { readBeforeSendReview } from "@/app/dashboard/_actions/estimate-review";
import type { Report } from "@/lib/estimates/review/contract";
import { sameEstimateVersionToken } from "@/lib/estimates/version-token";

export type ReviewSession = {
  owner: { userId: string; tenantId: string };
  projectId: string; versionId: string; token: string | null; open: boolean;
};

export type Decision = { kind: "exception" | "later"; note: string };
type Result = { report: Report; decisions: Record<number, Decision> };
type Read = "verify" | "refresh" | "more";

/** One instance per member, project and version. Only a fresh, identical report can reuse a decision. */
export function useBeforeSendReview({ open, token, projectId, versionId, owner }: ReviewSession) {
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState("");
  const [changed, setChanged] = useState(false);
  const [verified, setVerified] = useState(false);
  if (!open && verified) setVerified(false);
  const [loading, setLoading] = useState<Read>();
  const request = useRef<AbortController | null>(null);
  const previous = result?.report;
  const stale = !token ? "Enregistrez les modifications avant d’actualiser la revue."
    : previous && !sameEstimateVersionToken(previous.revision, token) ? "Le devis a changé. La revue est à actualiser."
    : changed ? "Les pièces ou les données de calcul ont changé. La revue est à actualiser." : "";

  async function read(mode: Read) {
    if (!token || !open || request.current || (mode !== "refresh" && stale)) return;
    if (mode === "more" && previous?.suite == null) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(mode);
    setError("");
    try {
      const response = await readBeforeSendReview({ projectId, versionId, token, owner,
        query: { theme: "avant_envoi", ...(mode === "more" && previous && { empreinte: previous.empreinte, debut: previous.suite }) } });
      if (controller.signal.aborted) return;
      if ("erreur" in response) {
        setError(response.erreur);
        setResult(undefined);
        return;
      }
      const next = response.report;
      if (next.theme !== "avant_envoi" || !next.bilan || next.version !== versionId || !sameEstimateVersionToken(next.revision, token)) {
        setError("La version affichée a changé. Rechargez le devis.");
        setResult(undefined);
        return;
      }
      if (previous && previous.empreinte !== next.empreinte && mode !== "refresh") {
        setChanged(true);
        return;
      }
      setChanged(false);
      setVerified(true);
      if (previous?.empreinte !== next.empreinte) setResult({ report: next, decisions: {} });
      else if (mode === "more") setResult(current => current && ({ ...current, report: {
        ...next, observations: [...current.report.observations, ...next.observations],
      } }));
    } catch {
      if (!controller.signal.aborted) {
        setResult(undefined);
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
    setResult(current => {
      if (!current) return current;
      const decisions = { ...current.decisions };
      if (decision) decisions[index] = decision;
      else delete decisions[index];
      return { ...current, decisions };
    });
  }

  return { result: verified ? result : undefined, stale, error, loading, read, decide };
}
