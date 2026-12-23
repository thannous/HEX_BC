"use client";

import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { StateSign } from "@/components/ui/state-sign";
import { formatCadQuantity } from "@/lib/cad/messages";
import { surveyVerdict, type SurveyCheck, type SurveyObject, type SurveyRun } from "@/lib/cad/survey";
import "./CadSurveyTables.css";

/** Lines shown before the rest is asked for, unless it is shorter than the row that asks. */
const FIRST = 12;
const shortened = <T,>(rows: readonly T[], all: boolean) => (all || rows.length <= FIRST + 3 ? rows : rows.slice(0, FIRST));

/** What the file is worth before its numbers are used: one verdict, then what is behind it. */
export function CadQuality({ checks, warnings = [] }: { checks: readonly SurveyCheck[]; /** What the reading itself left out, in words. */ warnings?: readonly string[] }) {
  const said: SurveyCheck[] = [...checks.filter((check) => check.level !== "note"), ...warnings.map((text): SurveyCheck => ({ level: "warn", text }))];
  const notes = checks.filter((check) => check.level === "note"), { level, title } = surveyVerdict(said);
  return (
    <div className="document-cad-quality">
      {level === "note"
        ? <p className="document-cad-verdict"><StateSign kind="validated" />{title}</p>
        : (
          <div className={level === "stop" ? "document-cad-warnings document-cad-stop" : "document-cad-warnings"} role={level === "stop" || warnings.length > 0 ? "alert" : undefined}>
            <p className="document-cad-verdict"><StateSign kind="blocking" className="text-current" />{title}</p>
            {said.map(({ text }) => <p key={text}>{text}</p>)}
          </div>
        )}
      {notes.map(({ text }) => <p key={text} className="document-cad-hint">{text}</p>)}
    </div>
  );
}

function More({ hidden, onShow }: { hidden: number; onShow(): void }) {
  return hidden > 0 && <Button type="button" variant="link" size="sm" onClick={onShow}>Voir les {hidden.toLocaleString("fr-FR")} autres</Button>;
}

function ObjectList({ objects, label }: { objects: readonly SurveyObject[]; label: string }) {
  const [all, setAll] = useState(false), shown = shortened(objects, all);
  return (
    <>
      <ul className="document-cad-layers document-cad-counts" aria-label={label}>
        {shown.map((object) => (
          <li key={`${object.nature}|${object.name}`}><span>{object.name}</span><strong>{object.count.toLocaleString("fr-FR")}</strong></li>
        ))}
      </ul>
      <More hidden={objects.length - shown.length} onShow={() => setAll(true)} />
    </>
  );
}

const sumOf = (objects: readonly SurveyObject[]) => objects.reduce((sum, { count }) => sum + count, 0).toLocaleString("fr-FR");

/** The objects by family, the fittings folded under them. */
export function CadObjects({ objects }: { objects: readonly SurveyObject[] }) {
  const own = objects.filter(({ kind }) => kind === "object"), fittings = objects.filter(({ kind }) => kind === "fitting");
  if (objects.length === 0) return null;
  return (
    <section aria-labelledby="cad-objects-title">
      <header><h3 id="cad-objects-title">Objets</h3><strong>{sumOf(own)}</strong></header>
      {own.length > 0 && <ObjectList objects={own} label="Objets par famille" />}
      {fittings.length > 0 && (
        <Disclosure label="Raccords" count={sumOf(fittings)}>
          <ObjectList objects={fittings} label="Raccords par famille" />
        </Disclosure>
      )}
    </section>
  );
}

/** The metres of each network, its sizes folded under it. */
export function CadRuns({ runs, hint }: { runs: readonly SurveyRun[]; hint?: string }) {
  const [all, setAll] = useState(false);
  const networks = useMemo(() => [...Map.groupBy(runs, ({ network }) => network)].map(([network, own]) => ({
    network, own, length: own.reduce((sum, run) => sum + run.length, 0), approximate: own.some((run) => run.approximate),
  })), [runs]);
  const shown = shortened(networks, all);
  if (runs.length === 0) return null;
  return (
    <section aria-labelledby="cad-runs-title">
      <header><h3 id="cad-runs-title">Réseaux</h3></header>
      {hint && <p className="document-cad-hint">{hint}</p>}
      <div className="document-cad-runs">
        {shown.map(({ network, own, length, approximate }) => (
          <Disclosure key={network} label={network} count={`${approximate ? "≈ " : ""}${formatCadQuantity(length)} m`}>
            <ul className="document-cad-counts">
              {own.map((run) => (
                <li key={`${run.nature}|${run.size}`}><span>{run.nature} · {run.size || "diamètre inconnu"}</span><span>{run.approximate && "≈ "}{formatCadQuantity(run.length)} m</span></li>
              ))}
            </ul>
          </Disclosure>
        ))}
      </div>
      <More hidden={networks.length - shown.length} onShow={() => setAll(true)} />
    </section>
  );
}
