"use client";

import { useEffect, useRef, useState } from "react";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { TakeoffActionError } from "@/lib/takeoff/action-result";
import { readHandAnalysisPlans } from "@/lib/takeoff/hand-analysis-client";
import { HAND_ANALYSIS_REFUSALS as refusals, type HandAnalysisPlan } from "@/lib/takeoff/hand-analysis-contracts";
import { evaluateTakeoffPreparation, type TakeoffPreparation, type TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { measurementPages } from "@/lib/takeoff/scope-restrictions";
import { openHandAnalysisOnce, useHandAnalysisPlans } from "./HandAnalysisOpenControl";
import { confirmPreparation } from "./TakeoffPreparationRecap";
import { preparationAtelierHref } from "./preparation-atelier";
import type { useTakeoffPreparation } from "./useTakeoffPreparation";

type Plan = TakeoffPreparationSource;
type Preparation = ReturnType<typeof useTakeoffPreparation>;

export function manualReadiness(draft: TakeoffPreparation, fileId: string) {
  // Same projection as the server's one-plan confirmation. The other plans stay
  // available for the next measurement and keep their own choices.
  const sources = draft.sources.map(source => source.kind !== "plan" || source.document_id === fileId
    ? source : { ...source, active: false, selected_in_plan_set: source.active });
  const retained = new Set(sources.filter(source => source.active).map(source => source.document_id));
  const checked = confirmPreparation({ ...draft, sources }, retained, true);
  return { retained, issue: evaluateTakeoffPreparation(checked, { requireExplicitConfirmations: true }).blockers[0] };
}

function samePages(source: Plan, plan: HandAnalysisPlan) {
  const pages = source.pages_before_deduplication ?? source.pages;
  return String([...new Set(pages)].sort((a, b) => a - b)) === String(plan.pages ?? []);
}

export function useDirectPreparation({
  projectId, planSetId, enabled, effective, record, confirmForHand, updateDraft, saveState, onBusyChange,
  previousChoice, refreshKey,
}: Pick<Preparation, "record" | "confirmForHand" | "updateDraft" | "saveState"> & {
  projectId: string; planSetId?: string | null; enabled: boolean;
  effective: TakeoffPreparation | null; previousChoice?: string; refreshKey: string;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [picked, pick] = useState(() => typeof window === "undefined" ? null : new URLSearchParams(location.search).get("metrePlan"));
  const [pages, setPages] = useState<Record<string, number>>(() => {
    if (!picked || typeof window === "undefined") return {};
    return { [picked]: Number(new URLSearchParams(location.search).get("feuille")) };
  });
  const [refresh, reread] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  const intent = useRef<{ key: string; id: string } | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const { plans, offered, reading } = useHandAnalysisPlans(projectId, enabled, `${refreshKey}:${refresh}`);
  const offeredById = new Map(plans.map(plan => [plan.plan_file_id, plan]));
  const choices = effective?.sources.filter(source => source.kind === "plan" && source.active &&
    source.plan_set_id === planSetId && measurementPages(source).length && offeredById.has(source.document_id)) ?? [];
  const selected = choices.find(source => source.document_id === picked)
    ?? choices.find(source => source.document_id === previousChoice) ?? choices[0];
  const plan = selected && offeredById.get(selected.document_id);
  const ready = Boolean(record?.confirmedAt && !record.needsSave && saveState === "saved");
  const resume = plan?.state === "analysed" && Boolean(plan.job_id);
  const confirm = !resume && (!ready || plan?.state !== "open" || !samePages(selected, plan));
  const check = effective && selected && !resume ? manualReadiness(effective, selected.document_id) : null;

  async function enter(page: number, navigate: (href: string) => void) {
    if (!selected || !plan || !planSetId || !effective || active.current || check?.issue || saveState === "error") return;
    const fileId = selected.document_id;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setBusy(true);
    onBusyChange?.(true);
    setError(null);
    const previous = new URLSearchParams(location.search);
    try {
      let target = plan;
      let revision = record?.revision;
      if (confirm && check) {
        updateDraft(latest => confirmPreparation(latest, check.retained, true));
        const confirmed = await confirmForHand([fileId]);
        if (signal.aborted) return;
        if (confirmed?.planFileIds.length !== 1 || confirmed.planFileIds[0] !== fileId) {
          setError("Le choix des plans a changé. Vérifiez les versions avant d’ouvrir l’atelier.");
          return;
        }
        revision = confirmed.revision;
        // Never open a different plan or a different set of pages after sealing the PDF.
        const fresh = await readHandAnalysisPlans(projectId, signal);
        const current = fresh.offered && fresh.plans.find(row => row.plan_file_id === fileId);
        if (!current) { setError(refusals.TAKEOFF_HAND_ANALYSIS_PLAN_CHANGED); return; }
        target = current;
      }
      if (signal.aborted) return;
      let opened;
      if (target.state === "analysed" && target.job_id) {
        opened = { jobId: target.job_id, planKey: target.plan_key, created: false };
      } else {
        if (target.state !== "open") { setError(target.reason ?? refusals.TAKEOFF_HAND_ANALYSIS_INVALID); return; }
        if (!samePages(selected, target)) { setError(refusals.TAKEOFF_HAND_ANALYSIS_PAGES_CHANGED); return; }
        if (!revision) { setError(refusals.TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED); return; }
        const key = JSON.stringify([fileId, target.pages, revision]);
        if (key !== intent.current?.key) intent.current = { key, id: crypto.randomUUID() };
        opened = await openHandAnalysisOnce(projectId, target, intent.current.id, revision);
      }
      if (signal.aborted) return;
      const href = await preparationAtelierHref({ projectId, planSetId, fileId, ...opened, measure: opened.created, page, previous, signal });
      if (!signal.aborted) navigate(href);
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof TakeoffActionError ? cause.message :
        userErrorMessage(cause, "Impossible d’ouvrir l’atelier. Vérifiez le plan et réessayez."));
    } finally {
      if (!signal.aborted) {
        setBusy(false);
        onBusyChange?.(false);
        if (!resume) reread(value => value + 1);
      }
      active.current = null;
    }
  }

  return { busy, pending: enabled && reading, plans: enabled && !reading ? plans : null, access: enabled && offered && selected && plan ? {
    page: pages[selected.document_id], selectPage: (page: number) => setPages(prev => ({ ...prev, [selected.document_id]: page })),
    choices, selected, plan, offeredById, resume, confirm, busy, error, issue: check?.issue, enter,
    pick: (id: string) => { if (!active.current) { setError(null); pick(id); } },
    unavailable: plan.state === "unavailable" && plan.reason !== refusals.TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED
      ? plan.reason : null,
  } : null };
}

export type DirectPreparation = NonNullable<ReturnType<typeof useDirectPreparation>["access"]>;
