"use client";

import dynamic from "next/dynamic";
import { useMemo, useState, type ReactNode } from "react";
import { z } from "zod";
import { Disclosure } from "@/components/ui/disclosure";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { dpgfSummary } from "@/lib/estimates/review/before-send-summary";
import { readFlagExplanation } from "@/lib/estimates/send-blocker-remedies";
import { studyCounts, type Study, type StudyRow } from "@/lib/estimates/review/study";
import { readNote, saveNote, studyScope } from "./study-notes";
import { StudySales } from "./StudySales";
import { StudyWorks, type WorkFilter } from "./StudyWorks";
import type { ReviewSession, Result } from "./useBeforeSendReview";

const StudyPlans = dynamic(() => import("./StudyPlans"), { ssr: false });
const tabs = { works: "Ouvrages", plans: "Comparatif A/B", sales: "Prix de vente", controls: "Contrôles", finish: "Avant remise" };
type Tab = keyof typeof tabs;
export type StudyView = { tab: Tab; lot: string; filter: WorkFilter; line: string; subject: string; point?: number };
export const firstView: StudyView = { tab: "works", lot: "", filter: "all", line: "", subject: "" };
type Props = {
  result: Result; study: Study; session: ReviewSession; view: StudyView; setView(next: StudyView): void;
  focus(id: string): void; consult?(ids: string[]): void; money(value: number): string; disabled: boolean;
  openPoint(index: number): void; renderPoint(index: number): ReactNode; children: ReactNode;
};

function Finish({ study, result, focus, show, full }: Pick<Props, "study" | "result" | "focus"> &
  { show(index?: number): void; full: ReturnType<typeof studyCounts> }) {
  const { excluded, unread, dpgf } = result.details!;
  const decisions = Object.entries(result.decisions ?? {});
  const summary = result.report.bilan!;
  return <section className="grid gap-2">
    <h3 className="font-semibold">Avant remise - version complète</h3>
    <p>Cette revue ne lève aucun blocage : seuls les contrôles d&apos;envoi et l&apos;approbation décident.</p>
    <p className="font-medium">{summary.alertes} alertes - {summary.aVerifier} contrôles à vérifier - {full.missing + full.replace} PU d&apos;achat à obtenir</p>
    {dpgf && <p>{dpgfSummary(dpgf)}</p>}
    {decisions.length > 0 && <Disclosure label="Mes décisions sur cette version" count={decisions.length}>
      <ul className="grid gap-2">{decisions.map(([index, decision]) => <li key={index}>
        <Button type="button" variant="link" className="max-w-full whitespace-normal text-left text-primary underline" onClick={() => show(Number(index))}>
          {study.titles[Number(index)]}
        </Button>
        <span className="ml-2">{decision.kind === "later" ? "À revoir" : "Exception - " + decision.note}</span>
      </li>)}</ul>
    </Disclosure>}
    {study.blockers == null ? <p role="alert">Vérification indisponible. Actualisez la revue.</p> :
      !study.blockers.length ? <p>Aucun blocage signalé lors de la dernière vérification.</p> :
      study.blockers.map(blocker => <div key={blocker.key} className="rounded-control border border-border p-2">
        <strong className="text-danger">{blocker.label}</strong>
        {readFlagExplanation(blocker) && <p>{blocker.description}</p>}
        {blocker.target?.lines.length ? <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
          {blocker.target.lines.map(line => <Button key={line.id} variant="link" type="button"
            className="max-w-full whitespace-normal text-left underline" onClick={() => focus(line.id)}>{line.title}</Button>)}
        </div> : null}
      </div>)}
    {([["Non lus ou incomplets", unread], ["Écartés de la lecture", excluded], ["Limites", result.report.limites]] as const)
      .map(([name, list]) => list.length > 0 && <Disclosure key={name} label={name} count={list.length}>
        <ul className="list-inside list-disc">{list.map((text, i) => <li key={i}>{text}</li>)}</ul>
      </Disclosure>)}
    <Button type="button" variant="outline" className="justify-self-start" onClick={() => show()}>Revoir tous les contrôles</Button>
  </section>;
}

export function StudyWorkspace({ study, session, view, setView, result, focus, money, consult, disabled,
  children, openPoint, renderPoint }: Props) {
  const scope = studyScope(session);
  const patch = (fields: Partial<StudyView>) => setView({ ...view, ...fields });
  const priceKey = (row: StudyRow) => scope + "/replace/" + row.fingerprint;
  const [error, setError] = useState(false);
  const [marked, setMarked] = useState(() => new Set(study.rows.filter(row =>
    row.state === "check" && readNote(priceKey(row), z.literal(true))).map(row => row.fingerprint)));
  const rows = useMemo(() => study.rows.map(row => marked.has(row.fingerprint)
    ? { ...row, state: "replace" as const, reasons: ["Prix reconstitué signalé sur cet appareil"] } : row), [study, marked]);
  function mark(row: StudyRow) {
    const next = new Set(marked);
    if (next.has(row.fingerprint)) next.delete(row.fingerprint);
    else next.add(row.fingerprint);
    setError(!saveNote(priceKey(row), next.has(row.fingerprint) || undefined));
    setMarked(next);
  }
  const lots = [...new Set(rows.map(row => row.lot))];
  const lot = lots.includes(view.lot) ? view.lot : "";
  const scoped = lot ? rows.filter(row => row.lot === lot) : rows;
  const ids = new Set(scoped.map(row => row.id));
  const flagged = new Set(rows.filter(r => marked.has(r.fingerprint)).map(r => r.id));
  const subjects = study.subjects.filter(s => s.lines.every(id => ids.has(id))).map(s =>
    s.lines.some(id => flagged.has(id)) ? { ...s, cents: null } : s);
  const c = studyCounts(scoped);
  const full = lot ? studyCounts(rows) : c;
  const metrics: [WorkFilter, string, number, string][] = [
    ["obtain", "PU à obtenir", c.missing + c.replace, c.missing + " absents - " + c.replace + " à remplacer"],
    ["check", "PU à vérifier", c.check, "Source ou conditions"],
    ["documented", "PU documentés", c.documented, "Sur " + c.purchases + " lignes d'achat"],
    ["quantities", "Quantités à revoir", c.quantities, "Absentes, nulles ou provisoires"],
    ["labor", "Pose à compléter", c.labor, "Temps ou taux manquant"],
  ];
  const incomplete = !study.bookRead || full.missing + full.replace + full.check + full.quantities + full.labor > 0 ||
    !!study.emptyKits.length || rows.some(r => r.active && !r.sale);
  const { tab, point } = view;
  function controls(index?: number) {
    patch({ tab: "controls", point: index });
    if (index != null) openPoint(index);
  }
  return <div className="grid min-w-0 gap-4 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <label className="flex min-w-0 items-center gap-2 font-medium">
        Périmètre
        <NativeSelect wrapperClassName="max-w-64" value={lot} onChange={e =>
          patch({ lot: e.target.value, tab: "works", filter: "all", point: undefined, line: "", subject: "" })}>
          <option value="">Ensemble du devis</option>
          {lots.map(name => <option key={name}>{name}</option>)}
        </NativeSelect>
      </label>
      <div className="text-right text-xs text-muted-foreground">
        V{result.report.bilan!.numero} - HT recalculé du devis entier - {incomplete ? "couverture incomplète" : "avant validation"}
        <strong className="ml-2 text-base tabular-nums text-foreground">{money(result.report.bilan!.montantHtCentimes)}</strong>
      </div>
    </div>
    {tab === "works" && <div className="grid grid-cols-2 gap-2 md:grid-cols-5" role="group" aria-label="Chiffres clés du périmètre">
      {metrics.map(([key, label, count, hint]) => {
        const selected = tab === "works" && view.filter === key;
        return <Button variant="ghost" key={key} type="button" aria-pressed={selected}
          onClick={() => patch({ tab: "works", filter: selected ? "all" : key, point: undefined })}
          className={"grid h-auto min-w-0 content-start items-start justify-start gap-1 whitespace-normal rounded-control border p-2 text-left text-foreground hover:bg-surface-subtle " +
            (selected ? "border-primary bg-surface-subtle" : "border-border")}>
          <span className="text-xs font-medium">{label}</span>
          <strong className={"text-2xl tabular-nums " + (key === "obtain" && count ? "text-danger" : "")}>
            {key === "documented" && !study.bookRead ? "-" : count}
          </strong>
          <span className="text-xs text-muted-foreground">{hint}</span>
        </Button>;
      })}
    </div>}
    {!study.bookRead && <p className="text-warning">Justificatifs tarifaires non contrôlés. Les montants saisis restent à vérifier.</p>}
    {tab === "works" && (study.emptyKits.length > 0 || !scoped.some(row => row.kit)) && <p className="text-xs text-muted-foreground">
      {study.emptyKits.length ? "Sous-détail indisponible pour " + study.emptyKits.join(", ") + "." :
        "Aucun kit détaillé dans ce périmètre."} Seuls les postes enregistrés sont comptés.
    </p>}
    {error && <p role="alert">Signalement temporaire. Le stockage local est indisponible.</p>}
    <div className="flex flex-wrap gap-x-4 gap-y-1 border-b border-border" role="group" aria-label="Rubriques de la revue">
      {(Object.keys(tabs) as Tab[]).map(key => key === "sales" && !study.canConsult ? null :
        <Button variant="ghost" key={key} type="button" aria-pressed={tab === key} onClick={() => patch({ tab: key, point: undefined })}
          className={"h-auto rounded-none border-0 border-b-2 px-0 py-2 font-medium transition-none " + (tab === key ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground")}>
          {tabs[key]}{key === "finish" && study.blockers?.length ? " - " + study.blockers.length : ""}
        </Button>)}
    </div>
    {tab === "works" && <StudyWorks rows={scoped} study={study} filter={view.filter} marked={marked} mark={mark}
      focus={focus} money={money} change={filter => patch({ filter })} consult={consult}
      plan={line => patch({ tab: "plans", line })} sale={subject => patch({ tab: "sales", subject })}
      point={controls} />}
    {tab === "plans" && <StudyPlans scope={scope} rows={scoped} plans={result.details?.plans ?? []}
      lineId={view.line} choose={line => patch({ line })} />}
    {tab === "sales" && study.canConsult && <StudySales session={session} subjects={subjects} selected={view.subject}
      choose={subject => patch({ subject })} money={money} focus={focus} disabled={disabled} />}
    {tab === "controls" && (point != null ? <>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={() => patch({ tab: "works", point: undefined })}>Retour aux ouvrages</Button>
        <Button type="button" variant="ghost" onClick={() => patch({ point: undefined })}>Tous les contrôles</Button>
      </div>
      {renderPoint(point)}
    </> : <>{lot && <p>Contrôles sur toute la version.</p>}{children}</>)}
    {tab === "finish" && <Finish study={study} result={result} focus={focus}
      show={controls} full={full} />}
  </div>;
}
