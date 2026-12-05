import { JourneyPageHeader } from "@/components/journey/JourneyPage";
import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { buttonVariants } from "@/components/ui/button";
import { DefinitionList, type DefinitionItem } from "@/components/ui/definition-list";
import { OneLine } from "@/components/ui/one-line";
import { StateSign } from "@/components/ui/state-sign";
import { formatTakeoffCompletionDate } from "@/lib/takeoff/completion-outcome";
import {
  earlierAnalysisHref,
  earlierAnalysisReturnHref,
  EARLIER_ANALYSIS_STATUS_LABELS,
  type EarlierAnalysisView,
} from "@/lib/takeoff/earlier-analysis";
import { listEarlierTakeoffAnalyses } from "@/lib/takeoff/earlier-analysis-server";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";
import { QUANTITY_FORMAT as quantity } from "@/lib/format/fr";

import "@/components/journey/journey.css";
import "./review/takeoff-review-register.css";

/**
 * « Analyse antérieure » on the affaire's takeoff page (lot 4, earlier-analysis.ts): beside the table of items, the
 * affaire's analyses that were not read against its list, once it has one; and each of them, read only, as it was kept.
 * Its review (and its send) stays one link away, as today. In the synthesis register: posée cards, register tables.
 */

const status = (value: string) => EARLIER_ANALYSIS_STATUS_LABELS[value] ?? "État inconnu";

/** The earlier analyses beside the table of items; nothing before the affaire has a list, or without any. */
export async function TakeoffEarlierAnalysesPanel({ projectId, query }: { projectId: string; query: URLSearchParams }) {
  let earlier: Awaited<ReturnType<typeof listEarlierTakeoffAnalyses>>;
  try {
    earlier = await listEarlierTakeoffAnalyses(projectId);
  } catch (error) {
    // A refused access is the table's to say; any other failure is said here, the table and the page left as they are.
    if (error !== null && typeof error === "object" && "status" in error && [403, 404].includes((error as { status: number }).status)) return null;
    return (
      <section className="review-card" aria-labelledby="analyses-anterieures">
        <div className="review-card-heading"><h2 id="analyses-anterieures">Analyses antérieures</h2></div>
        <p role="alert" className="review-state text-sm">
          <StateSign kind="blocking" />
          Les analyses antérieures de l’affaire n’ont pas pu être lues : rechargez la page.
        </p>
      </section>
    );
  }
  if (!earlier || earlier.entries.length === 0) return null;
  return (
    <section className="review-card" aria-labelledby="analyses-anterieures">
      <div className="review-card-heading">
        <h2 id="analyses-anterieures">Analyses antérieures</h2>
        <span className="review-card-fact"><span className="typo-data text-foreground">{earlier.entries.length}</span></span>
      </div>
      <p className="review-note">
        Ces analyses de l’affaire n’ont pas été lues contre la liste des postes : elles se consultent telles qu’elles ont été
        conservées, sans couverture des postes.
      </p>
      <ul className="review-sections" aria-label="Analyses antérieures de l’affaire">
        {earlier.entries.map((entry) => (
          <li key={entry.jobId} className="grid gap-1 text-sm">
            <OneLine className="font-medium text-foreground">{entry.fileName ?? "Analyse sans nom"}</OneLine>
            <span className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
              <span className="typo-data text-muted-foreground">
                niveau {entry.level} · {status(entry.status)} ·{" "}
                <time dateTime={entry.at}>{formatTakeoffCompletionDate(entry.at)}</time>
              </span>
              <Link href={earlierAnalysisHref(projectId, entry.jobId, query)} className="journey-text-action"
                aria-label={`Voir l’analyse antérieure ${entry.fileName ?? "sans nom"}`}>
                Voir l’analyse antérieure
              </Link>
            </span>
          </li>
        ))}
      </ul>
      {earlier.more ? <p className="review-note">Les plus anciennes sont dans « Suivi des analyses ».</p> : null}
    </section>
  );
}

/** One earlier analysis, read only. */
export function TakeoffEarlierAnalysisScreen({ projectId, projectName, view, query }: { projectId: string; projectName: string;
  view: EarlierAnalysisView; query: URLSearchParams }) {
  const back = earlierAnalysisReturnHref(projectId, query);
  const name = view.fileName ?? "Analyse sans nom";
  const warningsCount = view.warnings.length + view.unreadableWarnings;
  const facts: DefinitionItem[] = [
    { term: "État", value: status(view.status), mono: false },
    { term: "Niveau", value: view.level },
    ...(view.provider ? [{ term: "Fournisseur", value: view.provider }] : []),
    { term: "Lancée le", value: <time dateTime={view.startedAt}>{formatTakeoffCompletionDate(view.startedAt)}</time> },
    ...(view.finishedAt
      ? [{ term: "Terminée le", value: <time dateTime={view.finishedAt}>{formatTakeoffCompletionDate(view.finishedAt)}</time> }]
      : []),
    ...(view.failure ? [{ term: "Échec", value: view.failure, mono: false, tone: "danger" as const }] : []),
    { term: "Liste des postes", value: "Liste demandée non enregistrée", mono: false, tone: "muted" },
    { term: "Couverture", value: "Couverture inconnue", mono: false, tone: "muted" },
  ];
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6" data-testid="analyse-anterieure">
      <JourneyPageHeader
        breadcrumbs={[
          { label: "Affaires", href: "/dashboard/affaires" },
          { label: projectName, href: `/dashboard/affaires/${projectId}` },
          { label: "Métrés", href: back },
          { label: "Analyse antérieure" },
        ]}
        meta={(
          // Tracks from zero to the names' width: the uncut names never set the header's minimum width (the page
          // would widen on a phone), they show whole when there is room and share the line when there is not.
          <span className="grid min-w-0 grid-cols-[minmax(0,max-content)_minmax(0,max-content)] gap-1">
            <OneLine>{`${projectName} ·`}</OneLine>
            <OneLine>{name}</OneLine>
          </span>
        )}
        title="Analyse antérieure"
        stage="Étude"
        context="Une analyse de l’affaire qui n’a pas été lue contre la liste des postes, telle qu’elle a été conservée."
        actions={(
          <>
            {view.reviewable ? (
              <Link href={takeoffReviewHref({ projectId, jobId: view.jobId, versionId: view.versionId })}
                className={buttonVariants({ variant: "outline", size: "lg" })}>
                Ouvrir sa revue
              </Link>
            ) : null}
            <Link href={back} className={buttonVariants({ variant: "ghost", size: "lg" })}>Revenir aux postes</Link>
          </>
        )}
      />

      <div className="review-register">
        <div className="review-band">
          <div className="review-main">
            <section className="review-card" data-flush="" aria-labelledby="analyse-anterieure-lignes">
              <div className="review-card-heading">
                <h2 id="analyse-anterieure-lignes">Contributions observées ({view.rowsTotal})</h2>
              </div>
              {view.rows.length === 0 ? <p className="review-note">Cette analyse n’a conservé aucune ligne.</p> : (
                <div className="review-table-scroll">
                  <table className="register-table" data-register="synthese" aria-labelledby="analyse-anterieure-lignes">
                    <thead>
                      <tr>
                        <th scope="col">Désignation</th><th scope="col" data-figure="">Quantité</th><th scope="col">Unité</th>
                        <th scope="col">Page</th><th scope="col">Fichier</th><th scope="col">Écartée</th>
                      </tr>
                    </thead>
                    <tbody>
                      {view.rows.map((row) => (
                        <tr key={row.id}>
                          <th scope="row" className="w-full max-w-0"><OneLine className="min-w-[10rem]">{row.designation}</OneLine></th>
                          <td data-figure="">{quantity.format(row.quantity)}</td>
                          <td>{row.unit}</td>
                          <td className="typo-data">{row.page ?? "—"}</td>
                          <td className="typo-data text-muted-foreground">
                            {row.fileName ? <OneLine className="max-w-[12rem]">{row.fileName}</OneLine> : "—"}
                          </td>
                          <td>
                            {row.setAside ? (
                              <span className="review-state">
                                <StateSign kind="manual" />
                                <OneLine className="max-w-[16rem]">{row.setAside}</OneLine>
                              </span>
                            ) : <span className="text-muted-foreground">—</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {view.rowsTotal > view.rows.length ? (
                <p className="review-note">
                  Les {view.rows.length} premières lignes sur {view.rowsTotal} : les autres se consultent dans sa revue.
                </p>
              ) : null}
            </section>

            <section className="review-card" data-flush="" aria-labelledby="analyse-anterieure-tableaux">
              <div className="review-card-heading">
                <h2 id="analyse-anterieure-tableaux">Tableaux extraits ({view.tables.length})</h2>
              </div>
              {view.tables.length === 0 ? <p className="review-note">Cette analyse n’a conservé aucun tableau.</p> : view.tables.map((table, index) => (
                <div key={index} className="review-table-scroll">
                  <table className="register-table" data-register="synthese">
                    <caption className="review-subtitle px-6 text-left">
                      {table.title ?? `Tableau ${index + 1}`}{table.page ? ` · page ${table.page}` : ""}
                    </caption>
                    <thead><tr>{table.headers.map((header, column) => <th key={column} scope="col">{header}</th>)}</tr></thead>
                    <tbody>{table.rows.map((cells, row) => <tr key={row}>{cells.map((cell, column) => <td key={column}>{cell}</td>)}</tr>)}</tbody>
                  </table>
                </div>
              ))}
            </section>
          </div>

          <aside className="review-aside">
            <section className="review-card" aria-labelledby="analyse-anterieure-faits">
              <div className="review-card-heading">
                <h2 id="analyse-anterieure-faits">Faits de l’analyse</h2>
              </div>
              <DefinitionList items={facts} />
              <p className="review-note">
                Cette analyse n’a pas été lue contre la liste des postes : la liste qu’elle devait mesurer n’a pas été enregistrée, et ce
                qu’elle a couvert n’est pas connu. Rien n’y est complété d’après la liste ou le gabarit d’aujourd’hui, aucun poste n’y
                est dit non trouvé et aucune ligne n’y est dite vérifiée.
                {view.reviewable ? " Sa revue, où se fait son envoi au devis, reste ouverte comme avant." : ""}
              </p>
            </section>

            <section className="review-card" aria-labelledby="analyse-anterieure-avertissements">
              <div className="review-card-heading">
                <h2 id="analyse-anterieure-avertissements">Avertissements ({warningsCount})</h2>
              </div>
              {warningsCount === 0 ? <p className="review-note">Cette analyse n’a conservé aucun avertissement.</p> : (
                <ul className="grid gap-2 text-sm">
                  {view.warnings.map((warning, index) => (
                    <li key={index} className="flex items-start gap-2">
                      <StateSign kind="proposed" className="mt-1" />
                      <span>{warning.message}</span>
                    </li>
                  ))}
                  {view.unreadableWarnings > 0 ? (
                    <li className="flex items-start gap-2 text-muted-foreground">
                      <StateSign kind="manual" className="mt-1" />
                      <span>
                        {view.unreadableWarnings} avertissement{view.unreadableWarnings > 1 ? "s" : ""} conservé{view.unreadableWarnings > 1 ? "s" : ""} dans un format que cette version ne lit pas.
                      </span>
                    </li>
                  ) : null}
                </ul>
              )}
            </section>
          </aside>
        </div>
      </div>
    </div>
  );
}
