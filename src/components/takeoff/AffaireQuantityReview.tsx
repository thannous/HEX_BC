"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";

import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { ItemDetailPlanPane, type ItemDetailPlanResolution } from "./item-detail/ItemDetailPlanPane";
import { fetchItemDetailPlan, ItemDetailPlanError } from "@/lib/takeoff/item-detail-client";
import { itemDetailPlanErrorLabel } from "@/lib/takeoff/item-detail-labels";
import { fetchItemTable } from "@/lib/takeoff/item-table-client";
import { readItemTableAddress } from "@/lib/takeoff/item-table-query";
import styles from "./AtelierTypography.module.css";
import { TakeoffVectorViewer } from "./review/TakeoffVectorViewer";

function WorkshopProofPdf({ projectId, itemId, jobId, answerId, planKey, page, evidence, toolsCollapsed, vectorState }: {
  projectId: string; itemId: string; jobId: string; answerId: string; planKey: string;
  page: number; evidence: string | null; toolsCollapsed: boolean; vectorState: "missing" | "unavailable";
}) {
  const [resolution, setResolution] = useState<ItemDetailPlanResolution>({ state: "loading" });
  useEffect(() => {
    let active = true;
    fetchItemDetailPlan(projectId, { itemId, jobId, planKey, source: null }).then(view => {
      if (!active) return;
      setResolution(view.reading?.answer?.answerId === answerId && view.document.kind !== "dossier"
        ? { state: "ready", view }
        : { state: "error", message: "Cette réponse ne désigne plus ce plan pour ce poste." });
    }).catch((error: unknown) => {
      if (!active) return;
      const failure = error instanceof ItemDetailPlanError ? error : null;
      setResolution({ state: "error", message: itemDetailPlanErrorLabel(failure?.code ?? null, failure?.status ?? null) });
    });
    return () => { active = false; };
  }, [projectId, itemId, jobId, answerId, planKey]);
  return <section aria-label="PDF source de la preuve" className="grid min-h-0 min-w-0" data-workshop-viewer data-tools-hidden={toolsCollapsed || undefined}>
    <div data-workshop-plan className="flex min-h-0 flex-col gap-2">
      <h2>Plan · page {page}</h2>
      <ItemDetailPlanPane resolution={resolution} page={page} pagesOfInterest={[page]} requestedMissing={false}
        emptyMessage="Aucune référence de plan pour cette preuve." />
    </div>
    {!toolsCollapsed && <aside data-workshop-tools className="space-y-2">
      <h2>Preuve et décision</h2>
      <p>{vectorState === "missing" ? "Aucune lecture vectorielle sur cette page." : "La lecture vectorielle n’a pas pu être chargée."}</p>
      {evidence && <p>{evidence}</p>}
    </aside>}
  </section>;
}

export function AffaireQuantityReview({ projectId, name, acceptedAmount, viewerKey }: {
  projectId: string; name: string; acceptedAmount: string | null; viewerKey: string;
}) {
  const params = useSearchParams();
  const address = readItemTableAddress(params, "poste");
  const { data, error } = useSWR(["affaire-quantity-review", projectId, viewerKey, address], () =>
    fetchItemTable(projectId, address, true, { includeDpgfReference: true }));
  const rows = data?.page.lines ?? [];
  const selected = rows.find(row => row.itemId === params.get("ligne"));
  const selectedId = selected?.itemId;
  const reading = selected?.readings.find(entry => entry.answer?.answerId === params.get("lecture"));
  const page = Number(params.get("feuille"));
  const selectedAnswer = reading?.answer;
  const observation = selectedAnswer?.observations.find(entry => entry.page === page);
  const workshop = params.has("lecture");
  const [toolsCollapsed, setToolsCollapsed] = useState(false);
  const [postsCollapsed, setPostsCollapsed] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (workshop) heading.current?.focus();
    else if (selectedId) opener.current?.focus();
  }, [workshop, selectedId, reading?.answer?.answerId, page]);

  function navigate(values: Record<string, string | null>) {
    const next = new URLSearchParams(params.toString());
    if (!workshop && values.lecture && values.ligne && values.repere) {
      next.set("ligne", values.ligne);
      next.set("repere", values.repere);
      window.history.replaceState(null, "", "?" + next.toString());
      setToolsCollapsed(false);
      setPostsCollapsed(false);
    }
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    window.history.pushState(null, "", "?" + next.toString());
  }
  const back = () => navigate({ lecture: null, feuille: null, preuve: null });
  const Container = workshop ? "section" : "main";
  return <Container aria-labelledby="titre-revue-atelier" data-layout={workshop ? "workbench" : undefined} data-typography-workshop={workshop || undefined} className={workshop ? styles.workshop : "mx-auto w-full max-w-[96rem] space-y-5 px-4 py-4"}>
    <nav aria-label="Affaire" className={workshop ? "flex items-center gap-2 text-muted-foreground" : "flex items-center gap-2 text-sm text-muted-foreground"}>
      <Link className="underline" href={`/dashboard/affaires/${projectId}`}>{name}</Link>
      <span aria-hidden="true">/</span><span>{workshop ? "Atelier de métré" : "Revue de l’affaire"}</span>
    </nav>
    <header className="flex items-center justify-between gap-4 border-b border-border pb-4">
      <div><h1 id="titre-revue-atelier" ref={heading} tabIndex={-1} className="text-2xl font-semibold">{workshop ? "Atelier de métré" : "Revue de l’affaire"}</h1>
        {workshop && selected && <p className="mt-1 text-sm">{selected.sectionPath.join(" › ")} · {selected.label} · {reading?.planName} · p. {page}</p>}</div>
      {workshop ? <div className="flex flex-wrap gap-2">
        <Button variant="outline" aria-expanded={!postsCollapsed} aria-controls="atelier-postes" onClick={() => setPostsCollapsed(!postsCollapsed)}>
          {postsCollapsed ? "Afficher les postes" : "Masquer les postes"}
        </Button><Button variant="outline" aria-expanded={!toolsCollapsed} onClick={() => setToolsCollapsed(!toolsCollapsed)}>{toolsCollapsed ? "Afficher les outils" : "Masquer les outils"}</Button><Button variant="outline" onClick={back}>Revenir à la revue de l’affaire</Button></div>
        : acceptedAmount !== null && <p>Montant validé <strong>{acceptedAmount} HT</strong></p>}
    </header>
    {error ? <p role="alert">Impossible de lire les postes de cette affaire.</p> : !data ? <p role="status">Chargement des postes…</p> : workshop
      ? selected && reading && selectedAnswer && observation ? <div className={styles.workspace} data-posts-hidden={postsCollapsed || undefined}>
        <aside id="atelier-postes" hidden={postsCollapsed} className={styles.posts}>
          <h2>Postes affichés</h2>
          <p className={styles.caption}>{address.filter.sections?.join(" · ") || "Tous les lots"}{address.filter.gap === "review" && <> · <span className={styles.gap}>Écarts à arbitrer</span></>}</p>
          <table aria-label="Postes affichés dans l’atelier" className={styles.table}>
            <thead><tr><th>Poste</th><th>DPGF</th><th>Observé</th></tr></thead>
            <tbody>{rows.map(row => {
              const targets = row.readings.flatMap(source => {
                const answer = source.answer;
                if (!answer) return [];
                return [...new Set(answer.observations.map(entry => entry.page))].flatMap(number =>
                  number === null ? [] : [{ answerId: answer.answerId, number, name: source.planName }]);
              });
              return <tr key={row.itemId} aria-current={row.itemId === selectedId ? "true" : undefined}>
                <th scope="row">{targets.length === 0 ? row.label : targets.map(target => {
                  const key = target.answerId + ":" + target.number;
                  const label = targets.length > 1 ? row.label + " · " + target.name + " p. " + target.number : row.label;
                  return row.itemId === selectedId && target.answerId === reading.answer?.answerId && target.number === page
                    ? <span key={key}>{label}</span>
                    : <Button key={key} variant="link" className={styles.postLink}
                      onClick={() => navigate({ ligne: row.itemId, lecture: target.answerId, preuve: null, feuille: String(target.number), repere: key })}>
                      {label}
                    </Button>;
                })}</th>
                <td>{row.reference ? row.reference.quantity + " " + (row.expectedUnit ?? "") : "—"}</td>
                <td>{row.observed ? row.observed.quantity + " " + row.observed.unit + (row.observed.partial ? " (partiel)" : "") : "—"}</td>
              </tr>;
            })}</tbody>
          </table>
        </aside>
        <TakeoffVectorViewer key={[viewerKey, projectId, selected.itemId, selectedAnswer.answerId, reading.planKey, page].join(":")} jobId={selectedAnswer.jobId} planSetId={null} sourcePage={page} sourceName={reading.planName} workshopLayout toolsCollapsed={toolsCollapsed}
          renderSourcePdf={vectorState => <WorkshopProofPdf vectorState={vectorState} projectId={projectId} itemId={selected.itemId} jobId={selectedAnswer.jobId}
            answerId={selectedAnswer.answerId} planKey={reading.planKey} page={page} evidence={observation.evidence} toolsCollapsed={toolsCollapsed} />}
          proofSelection={{ id: params.get("preuve"), select: id => {
            const next = new URLSearchParams(params.toString());
            if (id) next.set("preuve", id);
            else next.delete("preuve");
            window.history.replaceState(null, "", "?" + next.toString());
          } }} focusItemIds={selectedAnswer.observations.filter(entry => entry.page === page).flatMap(entry => entry.vectorItemId ? [entry.vectorItemId] : [])} attestedPlan fill />
      </div> : <p role="status">{reading?.answer ? "La réponse ne désigne pas cette page." : "Aucune réponse de cette analyse pour ce poste."} Revenez à la revue pour choisir la feuille.</p>
      : <>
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
            <td className="p-3">{row.readings.flatMap(source => {
              const answer = source.answer;
              if (!answer) return [];
              return [...new Set(answer.observations.map(entry => entry.page))].filter(number => number !== null).map(number =>
                <div key={answer.answerId + ":" + number} className="flex items-center gap-3">
                  <span>{source.planName} · p. {number}</span>
                  <Button size="sm" variant="outline" ref={selected?.itemId === row.itemId && params.get("repere") === answer.answerId + ":" + number ? opener : undefined}
                    onClick={() => navigate({ ligne: row.itemId, lecture: answer.answerId, feuille: String(number), repere: answer.answerId + ":" + number })}>Atelier de métré</Button>
                </div>);
            })}</td></tr>)}</tbody></table>
          {rows.length === 0 && <p className="p-4">Aucun poste pour ces filtres.</p>}</div>
        {(data.page.offset > 0 || data.page.total > data.page.limit) && <nav aria-label="Pages des postes" className="flex gap-2">
          <Button disabled={!data.page.offset} onClick={() => navigate({ posteOffset: String(Math.max(0, data.page.offset - data.page.limit)), ligne: null })}>Précédent</Button>
          <Button disabled={data.page.offset + data.page.limit >= data.page.total} onClick={() => navigate({ posteOffset: String(data.page.offset + data.page.limit), ligne: null })}>Suivant</Button></nav>}
        <Link className={buttonVariants({ variant: "link" })} href={`/dashboard/affaires/${projectId}/takeoff`}>Tous les métrés de l’affaire</Link>
      </>}
  </Container>;
}
