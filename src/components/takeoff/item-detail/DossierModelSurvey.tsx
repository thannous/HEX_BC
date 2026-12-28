"use client";

import { useEffect, useId, useMemo, useState } from "react";

import { CadQuality } from "@/components/affaires/CadSurveyTables";
import { useIfcChoice } from "@/components/affaires/IntakeIfcNetworks";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { useCadOriginal } from "@/hooks/useCadOriginal";
import { affaireIntakeFileUrl } from "@/lib/affaires/intake";
import type { IfcModel } from "@/lib/cad/ifc";
import type { IfcIdentity } from "@/lib/cad/ifc-selection";
import { cadUnitChoices, cadWarningMessages } from "@/lib/cad/messages";
import type { CadDrawing } from "@/lib/cad/model";
import { DRAWING_RUNS_HINT, drawingSurvey, ifcSurvey, surveyVerdict, type CadSurvey } from "@/lib/cad/survey";
import { bimSurveyUnitKey } from "@/lib/takeoff/bim-survey";
import { modelSurveySheet } from "@/lib/takeoff/model-survey";

export type DossierModel = { documentId: string; fileName: string };
type Poste = { label: string; unit: string | null };
/** Told the lines the poste can take, or null while there are none to choose from. Must be stable. */
type OnSheet = (csv: string | null) => void;

/** A count depends neither on the unit a plan is drawn in, nor on what its runs lack. */
const isCounted = ({ unit }: Poste) => bimSurveyUnitKey(unit ?? "") === bimSurveyUnitKey("u");

/** The quality of the file, then its lines for the poste: none of a file whose numbers are wrong. */
function Survey({ survey, poste, warnings, hint, undecided, onSheet }: {
  survey: CadSurvey; poste: Poste; warnings?: string[]; hint?: string; /** The plan still waits for its unit. */ undecided?: boolean; onSheet: OnSheet;
}) {
  const { label, unit } = poste;
  const wrong = surveyVerdict(survey.checks).level === "stop";
  const sheet = useMemo(() => modelSurveySheet(survey, { label, unit }), [survey, label, unit]);
  const csv = wrong || sheet.lines === 0 ? null : sheet.csv;
  useEffect(() => { onSheet(csv); return () => onSheet(null); }, [csv, onSheet]);
  return (
    <>
      <CadQuality checks={isCounted(poste) ? survey.checks.filter((check) => check.about !== "metres") : survey.checks} warnings={warnings} />
      {!wrong && !undecided && sheet.lines === 0 && <p>{unit ? `Aucune quantité en ${unit} dans ce fichier.` : "Aucune quantité dans ce fichier."}</p>}
      {hint && csv && sheet.metres && <p className="text-sm text-muted-foreground">{hint}</p>}
    </>
  );
}

function DrawingSurvey({ drawing, poste, onSheet }: { drawing: CadDrawing; poste: Poste; onSheet: OnSheet }) {
  const id = useId();
  const units = useMemo(() => cadUnitChoices(drawing.units), [drawing]);
  const [unit, setUnit] = useState(units[0].value);
  const metresPerUnit = units.find((choice) => choice.value === unit)?.metresPerUnit ?? null;
  const survey = useMemo(() => drawingSurvey(drawing, { metresPerUnit, shown: drawing.layers.map((layer) => layer.visible) }), [drawing, metresPerUnit]);
  const warnings = useMemo(() => cadWarningMessages(drawing.warnings), [drawing]);
  return (
    <>
      {!isCounted(poste) && <Field>
        <FieldLabel htmlFor={`${id}-unit`}>Unité du dessin</FieldLabel>
        <NativeSelect id={`${id}-unit`} value={unit} onChange={(event) => setUnit(event.target.value)}>
          {units.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
        </NativeSelect>
      </Field>}
      <Survey survey={survey} poste={poste} warnings={warnings} hint={DRAWING_RUNS_HINT} undecided={metresPerUnit === null} onSheet={onSheet} />
    </>
  );
}

function ModelSurvey({ model, url, identity, poste, onSheet, onReload }: {
  model: IfcModel; url: string; identity?: IfcIdentity; poste: Poste; onSheet: OnSheet; onReload: () => void;
}) {
  // The networks kept in the dossier are those of the métré, here too.
  const choice = useIfcChoice(model, identity && { url, identity, canManage: false, reloadOriginal: onReload });
  const { kept, waiting, outdated, error } = choice;
  const survey = useMemo(() => ifcSurvey(model, { storey: null, shown: model.classes.map(() => true), networks: kept }), [model, kept]);
  if (waiting) return error
    ? <div role="alert" className="space-y-2"><p>{error}</p><Button type="button" size="sm" variant="outline" onClick={choice.reload}>Réessayer</Button></div>
    : <p role="status">Lecture des réseaux gardés…</p>;
  if (outdated) return <p role="alert">Les réseaux gardés sont ceux d&apos;une autre version. Ouvrez la maquette dans le dossier pour les choisir.</p>;
  return <Survey survey={survey} poste={poste} onSheet={onSheet}
    warnings={model.truncated.rows ? ["Trop de types différents : les derniers sont regroupés sans leur nom."] : undefined} />;
}

/** A plan or a model of the dossier, read here for one poste: what it is worth, and its lines in the poste's unit. */
export function DossierModelSurvey({ projectId, document, poste, onSheet }: { projectId: string; document: DossierModel; poste: Poste; onSheet: OnSheet }) {
  const { documentId, fileName } = document;
  const { state, retry } = useCadOriginal(useMemo(() => ({
    fileName, url: `${affaireIntakeFileUrl(projectId, documentId, "preview")}?download=1`,
    drawingUrl: /\.dwg$/i.test(fileName.trim()) ? affaireIntakeFileUrl(projectId, documentId, "drawing") : undefined,
  }), [projectId, documentId, fileName]));
  if (state.status === "idle" || state.status === "loading") {
    return <p role="status">{state.status === "loading" && state.converting ? "Conversion du DWG…" : "Lecture du fichier…"}</p>;
  }
  if (state.status === "ready" && state.original.kind === "drawing") return <DrawingSurvey drawing={state.original.drawing} poste={poste} onSheet={onSheet} />;
  if (state.status === "ready" && state.original.kind === "ifc") {
    return <ModelSurvey model={state.original.model} identity={state.original.identity} url={affaireIntakeFileUrl(projectId, documentId, "ifc-selection")}
      poste={poste} onSheet={onSheet} onReload={retry} />;
  }
  const message = state.status === "error" ? state.message : state.notice ?? "Le dessin de ce fichier n'a pas pu être lu.";
  return (
    <div role="alert" className="space-y-2">
      <p>{message}</p>
      {(state.status === "error" || state.retryable) && <Button type="button" size="sm" variant="outline" onClick={retry}>Réessayer</Button>}
    </div>
  );
}
