"use client";

import { ArrowLeft, ChevronRight, Maximize, Minimize } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";

import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { ItemDetailPlanPane, type ItemDetailPlanResolution } from "./item-detail/ItemDetailPlanPane";
import { rememberItemDetailOpener } from "./item-detail/ItemDetailOpenerFocus";
import type { TakeoffAnalysisPointProof } from "@/lib/takeoff/analysis-settings-contract";
import { ATELIER_NO_LOCATION, atelierAnalysisReturnHref, atelierItemsReturnHref, atelierProofParams, atelierProofs,
  TAKEOFF_ANALYSIS_POINT_PARAM } from "@/lib/takeoff/atelier-proof";
import { fetchItemDetailPlan, ItemDetailPlanError } from "@/lib/takeoff/item-detail-client";
import { itemDetailPlanErrorLabel } from "@/lib/takeoff/item-detail-labels";
import { fetchItemTable } from "@/lib/takeoff/item-table-client";
import { readItemTableAddress } from "@/lib/takeoff/item-table-query";
import { attestedTakeoffPlanHref } from "@/lib/takeoff/review-href";
import { UUID_PATTERN } from "@/lib/value-guards";
import shellStyles from "@/components/DashboardShell.module.css";

import styles from "./AtelierTypography.module.css";
import { TakeoffVectorViewer } from "./review/TakeoffVectorViewer";

function useWorkshopProofPlan(projectId: string, viewerKey: string,
  target: { itemId: string; jobId: string; answerId: string; planKey: string } | null): ItemDetailPlanResolution {
  const { data: view, error } = useSWR(target ? ["atelier-proof-plan", projectId, viewerKey, target] as const : null,
    ([, project, , request]) => fetchItemDetailPlan(project, { itemId: request.itemId, jobId: request.jobId, planKey: request.planKey, source: null }));
  if (!target) return { state: "none" };
  if (error) {
    const failure = error instanceof ItemDetailPlanError ? error : null;
    return { state: "error", message: itemDetailPlanErrorLabel(failure?.code ?? null, failure?.status ?? null) };
  }
  if (!view) return { state: "loading" };
  if (view.reading?.answer?.answerId !== target.answerId || !view.plan.planFileId || view.document.kind === "dossier" ||
    (view.document.kind === "unavailable" && view.document.reason === "several_copies")) {
    return { state: "error", message: "Cette réponse ne désigne plus ce plan pour ce poste." };
  }
  return { state: "ready", view };
}

function WorkshopSourcePdf({ resolution, page, evidence, vectorState }: {
  resolution: ItemDetailPlanResolution; page: number; evidence?: string | null; vectorState: "missing" | "unavailable";
}) {
  return <section aria-label="PDF source de la preuve" data-workshop-plan className={styles.sourcePdf}>
    <p role="status" className={styles.sourceEvidence}>
      {vectorState === "missing" ? "Aucune lecture vectorielle sur cette page." : "La lecture vectorielle n’a pas pu être chargée."}
      {evidence && <> · {evidence}</>}
      {vectorState === "missing" && <span className="block">{ATELIER_NO_LOCATION}</span>}
    </p>
    <ItemDetailPlanPane resolution={resolution} page={page} pagesOfInterest={[page]} requestedMissing={false} fitFrame
      emptyMessage="Aucune référence de plan pour cette preuve." />
  </section>;
}

export function AffaireQuantityReview({ projectId, name, acceptedAmount, viewerKey, analysisProof }: {
  projectId: string; name: string; acceptedAmount: string | null; viewerKey: string; analysisProof?: TakeoffAnalysisPointProof | null;
}) {
  const params = useSearchParams();
  const fromAnalysis = analysisProof !== undefined;
  const proofPage = analysisProof?.page;
  const address = readItemTableAddress(params, "poste");
  const { data, error } = useSWR(fromAnalysis ? null : ["affaire-quantity-review", projectId, viewerKey, address], () =>
    fetchItemTable(projectId, address, true, { includeDpgfReference: true, includeProofPlanNames: true }));
  const rows = data?.page.lines ?? [];
  const selected = rows.find(row => row.itemId === params.get("ligne"));
  const selectedId = selected?.itemId;
  const reading = selected?.readings.find(entry => entry.answer?.answerId === params.get("lecture"));
  const page = proofPage?.number ?? Number(params.get("feuille"));
  const selectedAnswer = reading?.answer;
  const observation = selectedAnswer?.observations.find(entry => entry.page === page);
  const workshop = fromAnalysis || params.has("lecture");
  const resolution = useWorkshopProofPlan(projectId, viewerKey, !fromAnalysis && workshop && selectedId && reading && selectedAnswer && observation
    ? { itemId: selectedId, jobId: selectedAnswer.jobId, answerId: selectedAnswer.answerId, planKey: reading.planKey } : null);
  const workshopPlan = resolution.state === "ready" ? resolution.view.plan : null;
  const planName = proofPage?.name ?? workshopPlan?.name;
  const proofChoice = (answerId: string, pageNumber: number, index: number) =>
    `${data?.proofPlanNames?.[answerId] ?? `Feuille ${index + 1}`} · p. ${pageNumber}`;
  const openingItemId = params.get("depuisPostes");
  const returnToItems = openingItemId && UUID_PATTERN.test(openingItemId) ? atelierItemsReturnHref(projectId, params.toString(),
    { itemId: openingItemId, offset: data?.page.offset ?? address.offset }) : null;
  const [leftPanel, setLeftPanel] = useState<"posts" | "tools" | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState(false);
  const workspace = useRef<HTMLElement>(null);
  const ownsFullscreen = useRef(false);
  const fullscreenButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (workshop) heading.current?.focus();
    else if (selectedId) opener.current?.focus();
  }, [workshop, selectedId, reading?.answer?.answerId, page]);

  useEffect(() => {
    if (!workshop) return;

    function syncFullscreen() {
      if (!ownsFullscreen.current) return;
      const current = document.fullscreenElement === document.documentElement;
      ownsFullscreen.current = current;
      setFullscreen(current);
      fullscreenButton.current?.focus({ preventScroll: true });
    }

    document.addEventListener("fullscreenchange", syncFullscreen);
    return () => {
      document.removeEventListener("fullscreenchange", syncFullscreen);
      if (ownsFullscreen.current) {
        ownsFullscreen.current = false;
        setFullscreen(false);
        if (document.fullscreenElement === document.documentElement) void document.exitFullscreen().catch(() => undefined);
      }
    };
  }, [workshop]);

  async function toggleFullscreen() {
    setFullscreenError(false);
    try {
      if (ownsFullscreen.current) {
        await document.exitFullscreen();
      } else {
        ownsFullscreen.current = true;
        await document.documentElement.requestFullscreen();
      }
    } catch {
      ownsFullscreen.current = document.fullscreenElement === document.documentElement;
      setFullscreenError(true);
    }
  }

  function navigate(values: Record<string, string | null>) {
    const next = new URLSearchParams(params.toString());
    if (!workshop && values.lecture && values.ligne && values.repere) {
      next.set("ligne", values.ligne);
      next.set("repere", values.repere);
      window.history.replaceState(null, "", "?" + next.toString());
      setLeftPanel(null);
      setFullscreenError(false);
    }
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    window.history.pushState(null, "", "?" + next.toString());
  }
  const loadMessage = error ? <p role="alert">Impossible de lire les postes de cette affaire.</p>
    : <p role="status">Chargement des postes…</p>;
  if (workshop) return (
    <section ref={workspace} aria-labelledby="titre-revue-atelier" data-layout="workbench" data-typography-workshop className={styles.workshop}
      onKeyDown={event => {
        if (event.key === "Escape" && !event.defaultPrevented && ownsFullscreen.current) {
          event.preventDefault();
          void document.exitFullscreen().catch(() => setFullscreenError(true));
        }
      }}>
      <h1 id="titre-revue-atelier" ref={heading} tabIndex={-1} className="sr-only">Atelier de métré</h1>
      <header className={`${shellStyles.contextBar} ${styles.header}`}>
        <nav className={styles.breadcrumbs} aria-label="Fil d’Ariane de l’Atelier">
          <Link href="/dashboard/affaires" className={styles.ancestor}>Affaires</Link>
          <ChevronRight className={styles.ancestor} aria-hidden="true" />
          <Link href={`/dashboard/affaires/${projectId}`} className={styles.ancestor} title={name}>{name}</Link>
          <ChevronRight className={styles.ancestor} aria-hidden="true" />
          {fromAnalysis ? (
            <Link href={atelierAnalysisReturnHref(projectId, params.toString())} scroll={false} className={buttonVariants({ variant: "ghost", size: "sm" })}
              aria-label="Revenir aux analyses">
              <ArrowLeft className={styles.backIcon} aria-hidden="true" />Analyses
            </Link>
          ) : returnToItems && openingItemId ? (
            <Link href={returnToItems} scroll={false} className={buttonVariants({ variant: "ghost", size: "sm" })} aria-label="Revenir aux postes"
              onNavigate={() => rememberItemDetailOpener(projectId, viewerKey,
                new URL(returnToItems, window.location.origin).search, openingItemId, "label")}>
              <ArrowLeft className={styles.backIcon} aria-hidden="true" />Postes
            </Link>
          ) : (
            <Button size="sm" variant="ghost" aria-label="Revenir à la revue de l’affaire" onClick={() => navigate({ lecture: null, feuille: null, preuve: null, surface: null, zoneDeduite: null })}>
              <ArrowLeft className={styles.backIcon} aria-hidden="true" />Revue
            </Button>
          )}
          <ChevronRight aria-hidden="true" />
          <p aria-current="page">Atelier<span className={styles.contextLongLabel}> de métré</span></p>
        </nav>
        {planName && <p className={styles.sheet} title={planName} aria-label={`${planName} · page ${page}`}>
          <span>{planName}</span><span>p. {page}</span>
        </p>}
        {(!fromAnalysis || proofPage) && <Button ref={fullscreenButton} size="sm" variant="outline" aria-label={fullscreen ? "Quitter le plein écran" : "Plein écran"}
          className={styles.fullscreen} aria-pressed={fullscreen} title={fullscreen ? "Quitter le plein écran" : "Plein écran"} onClick={() => void toggleFullscreen()}>
          {fullscreen ? <Minimize aria-hidden="true" /> : <Maximize aria-hidden="true" />}
          <span>{fullscreen ? "Quitter le plein écran" : "Plein écran"}</span>
        </Button>}
      </header>
      {fullscreenError && <p role="status">Le plein écran est indisponible dans cette fenêtre.</p>}
      {fromAnalysis ? (analysisProof && proofPage ? <div className={styles.workspace}>
        <TakeoffVectorViewer key={params.get(TAKEOFF_ANALYSIS_POINT_PARAM)} jobId={proofPage.jobId} planSetId={null} sourcePage={page}
          sourcePlanFileId={proofPage.fileId} focusItemIds={proofPage.vectorItemIds} attestedPlan fill readOnly
          renderSourcePdf={vectorState => <WorkshopSourcePdf page={page} vectorState={vectorState} resolution={{ state: "ready", view: {
            plan: { key: proofPage.fileId, name: proofPage.name, planFileId: proofPage.fileId, generation: null,
              contentSha256: null, pageCount: null, pagesRead: [page] },
            reading: null, document: { kind: "attested", href: attestedTakeoffPlanHref(proofPage.jobId, proofPage.fileId) },
          } }} />}
          workshop={{ root: workspace, leftPanel, setLeftPanel, postLabel: analysisProof.label, posts: <p>{analysisProof.label}</p> }} />
      </div> : <p role="status" className={styles.readingStatus}>{analysisProof
        ? `${analysisProof.label} · ${analysisProof.unavailable ? "La feuille d’origine est indisponible." : "Aucun emplacement repéré pour ce poste."}`
        : "Ce poste n’est plus disponible dans cette lecture."}</p>)
      : error || !data ? loadMessage
      : resolution.state === "loading" ? <p role="status" className={styles.readingStatus}>Chargement du plan de la réponse…</p>
      : resolution.state === "error" ? <p role="status" className={styles.readingStatus}>{resolution.message}</p>
      : selected && selectedAnswer && observation && workshopPlan?.planFileId ? <div className={styles.workspace}>
        <TakeoffVectorViewer key={[viewerKey, projectId, selected.itemId, selectedAnswer.answerId, workshopPlan.planFileId, page].join(":")}
          jobId={selectedAnswer.jobId} planSetId={null} sourcePage={page} sourcePlanFileId={workshopPlan.planFileId}
          renderSourcePdf={vectorState => <WorkshopSourcePdf resolution={resolution} vectorState={vectorState} page={page} evidence={observation.evidence} />}
          workshop={{ root: workspace, leftPanel, setLeftPanel, postLabel: selected.label, posts: <>
          <p className={styles.caption}><span className={styles.narrowAffaire}>{name}<br /></span>{address.filter.sections?.join(" · ") || "Tous les lots"}{address.filter.gap === "review" && <> · <span className={styles.gap}>Écarts à arbitrer</span></>}</p>
          <table aria-label="Postes affichés dans l’atelier" className={styles.table}>
            <thead><tr><th>Poste</th><th>DPGF</th><th>Observé</th></tr></thead>
            <tbody>{rows.map(row => {
              const targets = atelierProofs(row, returnToItems && address.scope.kind === "plan" ? address.scope.planKey : undefined);
              return <tr key={row.itemId} aria-current={row.itemId === selectedId ? "true" : undefined}>
                <th scope="row">{targets.length === 0 ? row.label : targets.map((target, index) => {
                  const targetParams = atelierProofParams(target);
                  const key = targetParams.repere;
                  const label = targets.length > 1 ? `${row.label} · ${proofChoice(target.answerId, target.page, index)}` : row.label;
                  return row.itemId === selectedId && target.answerId === selectedAnswer.answerId && target.page === page
                    ? <span key={key}>{label}</span>
                    : <Button key={key} variant="link" className={styles.postLink}
                      onClick={() => navigate({ ...targetParams, preuve: null, surface: null, zoneDeduite: null })}>
                      {label}
                    </Button>;
                })}</th>
                <td>{row.reference ? row.reference.quantity + " " + (row.expectedUnit ?? "") : "—"}</td>
                <td>{row.observed ? row.observed.quantity + " " + row.observed.unit + (row.observed.partial ? " (partiel)" : "") : "—"}</td>
              </tr>;
            })}</tbody>
          </table>
          </> }}
          reviewQuery={params.toString()} proofSelection={{ id: params.get("preuve"), select: id => {
            const next = new URLSearchParams(params.toString());
            if (id) next.set("preuve", id);
            else next.delete("preuve");
            window.history.replaceState(null, "", "?" + next.toString());
          } }} focusItemIds={selectedAnswer.observations.filter(entry => entry.page === page).flatMap(entry => entry.vectorItemId ? [entry.vectorItemId] : [])} attestedPlan fill />
      </div> : <p role="status">{reading?.answer ? "La réponse ne désigne pas cette page." : "Aucune réponse de cette analyse pour ce poste."}{" "}
        {returnToItems ? "Revenez aux postes pour choisir une autre lecture." : "Revenez à la revue pour choisir la feuille."}</p>}
    </section>
  );

  return <main aria-labelledby="titre-revue-atelier" className="mx-auto w-full max-w-[96rem] space-y-5 px-4 py-4">
    <nav aria-label="Affaire" className="flex items-center gap-2 text-sm text-muted-foreground">
      <Link className="underline" href={`/dashboard/affaires/${projectId}`}>{name}</Link>
      <span aria-hidden="true">/</span><span>Revue de l’affaire</span>
    </nav>
    <header className="flex items-center justify-between gap-4 border-b border-border pb-4">
      <h1 id="titre-revue-atelier" className="text-2xl font-semibold">Revue de l’affaire</h1>
      {acceptedAmount !== null && <p>Montant validé <strong>{acceptedAmount} HT</strong></p>}
    </header>
    {error || !data ? loadMessage : <>
        <div className="flex flex-wrap items-end gap-4">
          <label className="grid gap-1 text-sm">Lot
            <NativeSelect value={address.filter.sections?.[0] ?? ""} onChange={event => navigate({ posteSection: event.target.value, posteOffset: null, ligne: null })}>
              <option value="">Tous les lots</option>{data.facets.sections?.map(lot => <option key={lot.value}>{lot.value}</option>)}
            </NativeSelect></label>
          <label className="grid gap-1 text-sm">Quantités
            <NativeSelect value={address.filter.gap ?? ""} onChange={event => navigate({ posteGap: event.target.value, posteOffset: null, ligne: null })}>
              <option value="">Tous les postes</option><option value="review">Écarts à arbitrer</option>
            </NativeSelect></label>
        </div>
        <div className="overflow-auto rounded-lg border border-border"><table aria-label="Quantités par lot et poste" className="w-full text-left text-sm">
          <thead className="bg-muted text-muted-foreground"><tr>{["Lot et poste", "DPGF", "Quantité observée", "Décision", "Feuille"].map(title => <th className="p-3" key={title}>{title}</th>)}</tr></thead>
          <tbody>{rows.map(row => <tr key={row.itemId} className="border-t border-border">
            <td className="p-3"><div className="text-xs text-muted-foreground">{row.sectionPath.join(" › ")}</div><strong>{row.label}</strong></td>
            <td className="p-3">{row.reference ? row.reference.quantity + " " + (row.expectedUnit ?? "") : "—"}</td>
            <td className="p-3">{row.observed ? row.observed.quantity + " " + row.observed.unit + (row.observed.partial ? " (partielle)" : "") : "—"}</td>
            <td className="p-3">{row.gap?.requiresReview ? <Badge variant="warning">Écart à arbitrer</Badge> : row.retained ? (row.retained.partial ? "Quantité retenue partielle" : "Quantité retenue") : "—"}</td>
            <td className="p-3">{atelierProofs(row).map((target, index) => {
              const targetParams = atelierProofParams(target);
              return <div key={targetParams.repere} className="flex items-center gap-3">
                <span>{proofChoice(target.answerId, target.page, index)}</span>
                <Button size="sm" variant="outline" ref={selectedId === row.itemId && params.get("repere") === targetParams.repere ? opener : undefined}
                  onClick={() => navigate(targetParams)}>Atelier de métré</Button>
              </div>;
            })}</td></tr>)}</tbody></table>
          {rows.length === 0 && <p className="p-4">Aucun poste pour ces filtres.</p>}</div>
        {(data.page.offset > 0 || data.page.total > data.page.limit) && <nav aria-label="Pages des postes" className="flex gap-2">
          <Button disabled={!data.page.offset} onClick={() => navigate({ posteOffset: String(Math.max(0, data.page.offset - data.page.limit)), ligne: null })}>Précédent</Button>
          <Button disabled={data.page.offset + data.page.limit >= data.page.total} onClick={() => navigate({ posteOffset: String(data.page.offset + data.page.limit), ligne: null })}>Suivant</Button></nav>}
        <Link className={buttonVariants({ variant: "link" })} href={`/dashboard/affaires/${projectId}/takeoff`}>Tous les métrés de l’affaire</Link>
      </>}
  </main>;
}
