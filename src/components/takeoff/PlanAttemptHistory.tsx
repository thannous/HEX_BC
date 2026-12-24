"use client";

import { useState } from "react";
import Link from "next/link";
import { Disclosure } from "@/components/ui/disclosure";
import { useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";

import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";
import { PARIS_SHORT_DAY_FORMAT } from "@/lib/format/fr";
import { fetchTakeoffActivityCenter } from "@/lib/takeoff/activity-client";
import { cancelTakeoffJob, isTakeoffApiError, resubmitTakeoffJob } from "@/lib/takeoff/client";
import type { PlanAttempt, PlanSheetRow } from "@/lib/takeoff/plan-sheet";
import { planSheetView, setPlanSheetView } from "@/lib/takeoff/plan-review-navigation";
import { formatTakeoffObjectives } from "@/lib/takeoff/preparation";
import { TakeoffJobActions, TakeoffJobResumeDetails, type ActionKind } from "./TakeoffJobActions";
import { plural } from "@/lib/text/plural";

const when = (value: string) => PARIS_SHORT_DAY_FORMAT.format(new Date(value));

export function PlanAttemptHistory({ row, projectId, viewerKey, onClose }: {
  row: PlanSheetRow; projectId: string; viewerKey: string; onClose: () => void;
}) {
  return (
    <Sheet open onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent className="min-w-0 gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-lg">
        <SheetHeader className="border-b pr-12">
          <SheetTitle>Historique du plan</SheetTitle>
          <SheetDescription className="wrap-anywhere">{row.name} · {row.attempts.length} {row.attempts.length === 1 ? "tentative" : "tentatives"}</SheetDescription>
        </SheetHeader>
        <ol className="min-h-0 divide-y overflow-y-auto overscroll-contain px-4 wrap-anywhere">
          {row.attempts.map((attempt) => (
            <AttemptDetails key={attempt.id} projectId={projectId} viewerKey={viewerKey} attempt={attempt} />
          ))}
        </ol>
      </SheetContent>
    </Sheet>
  );
}

const states = {
  succeeded: "Analysé",
  failed: "Échoué",
  running: "En cours",
  canceled: "Arrêté",
  hand: "Mesure à la main",
};

function AttemptDetails({
  projectId,
  viewerKey,
  attempt,
}: {
  projectId: string;
  viewerKey: string;
  attempt: PlanAttempt;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<ActionKind>();
  const [commandError, setCommandError] = useState("");
  const router = useRouter();
  const search = useSearchParams();
  const params = new URLSearchParams({
    view: "takeoff", lectureAnalyse: attempt.requestId ? `request:${attempt.requestId}` : `job:${attempt.id}`,
  });
  setPlanSheetView(params, planSheetView(search));
  const { data, error, mutate } = useSWR(
    open ? ["suivi-tentative", viewerKey, projectId, attempt.id, attempt.state] : null,
    () => fetchTakeoffActivityCenter(projectId, { jobId: attempt.id, view: "tracking", limit: 1 }),
  );
  const job = data?.jobs.find((j) => j.jobId === attempt.id);
  return (
    <li className="space-y-2 py-4 text-foreground-secondary">
      <p className="font-semibold text-foreground">
        {when(attempt.createdAt)} · {states[attempt.state]}
        {attempt.reason && ` · ${attempt.reason}`}
      </p>
      <p>
        {formatTakeoffObjectives(attempt.objective)} ·{" "}
        {attempt.pages.length ? `Pages ${attempt.pages.join(", ")}` : "Toutes les pages retenues"}
        {attempt.choices &&
          (attempt.choices.itemIds ? ` · Postes sélectionnés · ${attempt.itemLabels.join(", ")}` : " · Toute la liste")}
      </p>
      {attempt.choices?.instruction && (
        <p className="whitespace-pre-wrap break-words">Consigne du chiffreur · {attempt.choices.instruction}</p>
      )}
      <Link
        className="inline-flex items-center text-primary underline pointer-coarse:min-h-11"
        href={`/dashboard/affaires/${projectId}?${params}`}
      >
        Consulter cette lecture
      </Link>
      <Disclosure label="Détails de la lecture" open={open} onOpenChange={setOpen}>
        {job ? (
          <div>
            {job.model && <p>Modèle · {job.model}</p>}
            {job.reasoningEffort && <p>Effort · {job.reasoningEffort}</p>}
            <p>{plural(job.itemCount, "ligne lue", "lignes lues")}</p>
            <p>Couverture DPGF · {job.coveragePercent === null ? "Non évaluée" : `${job.coveragePercent} %`}</p>
            <TakeoffJobResumeDetails job={job} />
            {(job.resume?.action === "retry_now" || job.canCancel) && (
              <TakeoffJobActions job={job} projectId={projectId} pendingAction={pending} onAction={async (id, kind) => {
                setPending(kind);
                setCommandError("");
                try {
                  if (kind === "resubmit") await resubmitTakeoffJob(id);
                  else await cancelTakeoffJob(id);
                  wakeAnalysisProgress();
                  void mutate();
                  router.refresh();
                } catch (error) {
                  setCommandError(isTakeoffApiError(error) ? error.message : "Impossible de modifier cette tentative.");
                } finally {
                  setPending(undefined);
                }
              }} />
            )}
            {commandError && <p role="alert">{commandError}</p>}
          </div>
        ) : (
          <p>{error ? "Détails indisponibles." : "Chargement…"}</p>
        )}
      </Disclosure>
    </li>
  );
}
