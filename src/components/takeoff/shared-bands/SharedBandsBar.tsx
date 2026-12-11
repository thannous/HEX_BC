"use client";

import { useId, useState, type FormEvent } from "react";

import { useCountMarks } from "@/components/takeoff/count-marks/countMarksContext";
import { useHandMeasuresScope } from "@/components/takeoff/hand-measures/handMeasuresContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { WorkspaceNote } from "@/components/workspace";
import { canRemoveRecordedCountMark } from "@/lib/takeoff/count-marks-view";
import { joinNames, marksInBands, sharedBandToPlaceLabel } from "@/lib/takeoff/shared-bands/bands";
import { plural } from "@/lib/text/plural";

import { useSharedBands, type SharedBandsContextValue } from "./sharedBandsContext";

/**
 * The shared bands' bar over the plan (in the notes the panels leave free): what the sheet's bands leave out, the
 * gesture to place here a band declared on another sheet, the instruction while a band is drawn and the form that
 * names it (the other sheet of the level and the one that counts it), and the poste's counted marks inside a band this
 * sheet does not count, removed only by the member's gesture and the marks' own save (reason « Doublon »). Declaring a
 * band starts from the screen's « Actions » (useDeclareSharedBand): with nothing to say, the bar is not shown.
 */

const touch = "pointer-coarse:h-11";

export function SharedBandsBar({ vectorSentence = null }: {
  /** What the bands leave out of « Retenir cette longueur » on this plan, when they leave something out. */
  vectorSentence?: string | null;
}) {
  const bands = useSharedBands();
  if (!bands) return null;
  if (bands.drawn) return <WorkspaceNote><DrawnForm bands={bands} /></WorkspaceNote>;
  if (bands.drawing) return <WorkspaceNote><Drawing bands={bands} /></WorkspaceNote>;
  return <Idle bands={bands} vectorSentence={vectorSentence} />;
}

/**
 * Draws a band to declare on this sheet: what « Déclarer une bande commune » does from the screen's « Actions ». Null
 * where it is not offered: no bands on the plan shown, a member who may not edit them, or a band already being drawn or
 * named (the bar holds it then).
 */
export function useDeclareSharedBand(): (() => void) | null {
  const bands = useSharedBands();
  const start = useStartBand(bands);
  if (!bands?.canEdit || bands.drawing || bands.drawn) return null;
  return () => start(null);
}

/** One tool on the plan at a time: drawing a band turns the hand measures' tool off first, « Tracer puis choisir »
 *  included (the scope's, whatever the poste's unit). */
function useStartBand(bands: SharedBandsContextValue | null) {
  const hand = useHandMeasuresScope();
  return (placing: string | null) => {
    hand?.setTool(null);
    bands?.start("rectangle", placing);
  };
}

function Idle({ bands, vectorSentence }: { bands: SharedBandsContextValue; vectorSentence: string | null }) {
  const marks = useCountMarks();
  const start = useStartBand(bands);
  const notice = bands.notice;
  const inBand = marks && marks.status === "ready" && marks.canEdit
    ? marksInBands(marks.shown.filter((mark) => mark.mark && canRemoveRecordedCountMark(mark.state)), bands.zones) : [];
  const countedOn = joinNames(bands.zones.map((zone) => zone.countedOn));
  const removeMarks = () => {
    if (!marks) return;
    // One batch, refused whole when the draft would pass one save's limit. The removals wait for the marks' own save:
    // their panel opens on it, or on the notice that says why nothing was removed.
    marks.removeLegendMarks(inBand.map((mark) => mark.markId), { reason: "duplicate", note: `Bande commune : compté sur ${countedOn}.` });
    marks.panel?.set(true);
  };
  // The bands declared elsewhere that wait to be placed here: a task of this sheet, said where it is drawn.
  const toPlace = bands.canEdit ? bands.toPlace : [];
  if (!bands.here.length && !toPlace.length && !notice && !vectorSentence) return null;
  return (
    <WorkspaceNote tone={notice?.tone === "warning" ? "warning" : "neutral"}>
      <div className="flex flex-col gap-2" data-testid="bandes-communes-barre">
        {notice ? (
          <p className="flex flex-wrap items-center gap-2 text-sm">
            {notice.text}
            {notice.restore ? <Button size="xs" variant="outline" className={touch} onClick={bands.restore}>Rétablir</Button> : null}
            <Button size="xs" variant="ghost" className={touch} onClick={bands.dismissNotice}>Fermer</Button>
          </p>
        ) : null}
        {bands.here.length ? (
          <ul className="flex flex-col gap-1 text-sm">
            {bands.here.map((here) => <li key={here.band.id} data-testid="bande-commune-ici">{here.label}</li>)}
          </ul>
        ) : null}
        {inBand.length ? (
          <p className="flex flex-wrap items-center gap-2 text-sm text-warning" data-testid="bande-commune-reperes">
            {plural(inBand.length, "repère du poste est", "repères du poste sont")} dans la bande comptée sur {countedOn}.
            <Button size="xs" variant="outline" className={touch} onClick={removeMarks}>
              {inBand.length > 1 ? `Retirer ces ${inBand.length} repères` : "Retirer ce repère"}
            </Button>
          </p>
        ) : null}
        {vectorSentence ? <p className="text-sm" data-testid="bande-commune-lecture">{vectorSentence}</p> : null}
        {toPlace.length ? (
          <div className="flex flex-wrap items-center gap-2">
            {toPlace.map((band) => (
              <Button key={band.id} size="xs" variant="outline" className={touch} onClick={() => start(band.id)}>
                Placer ici : {sharedBandToPlaceLabel(band)}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
    </WorkspaceNote>
  );
}

function Drawing({ bands }: { bands: SharedBandsContextValue }) {
  const drawing = bands.drawing!;
  const placing = drawing.placing ? bands.bands.find((band) => band.id === drawing.placing) : null;
  const instruction = drawing.mode === "rectangle"
    ? drawing.points.length ? "Touchez le coin opposé de la bande." : "Touchez un coin de la bande sur le plan."
    : drawing.points.length < 3 ? "Touchez chaque sommet de la bande." : "Touchez le premier sommet, ou « Fermer la bande ».";
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="bande-commune-trace">
      <span className="font-medium">{placing ? `Placer la bande de ${placing.sides[0].name} sur cette feuille` : "Bande commune"} :</span>
      <span>{instruction}</span>
      <div role="group" aria-label="Forme de la bande" className="flex gap-1">
        <Button size="xs" variant={drawing.mode === "rectangle" ? "secondary" : "ghost"} aria-pressed={drawing.mode === "rectangle"} className={touch}
          onClick={() => bands.setMode("rectangle")}>Rectangle</Button>
        <Button size="xs" variant={drawing.mode === "polygon" ? "secondary" : "ghost"} aria-pressed={drawing.mode === "polygon"} className={touch}
          onClick={() => bands.setMode("polygon")}>Polygone</Button>
      </div>
      {drawing.mode === "polygon" && drawing.points.length >= 3
        ? <Button size="xs" className={touch} onClick={bands.finish}>Fermer la bande</Button> : null}
      {drawing.points.length ? <Button size="xs" variant="ghost" className={touch} onClick={bands.undoPoint}>Annuler le dernier point</Button> : null}
      <Button size="xs" variant="ghost" className={touch} onClick={bands.cancel}>Annuler</Button>
    </div>
  );
}

function DrawnForm({ bands }: { bands: SharedBandsContextValue }) {
  const ids = { here: useId(), other: useId(), counted: useId(), names: useId() };
  const placing = bands.drawn?.placing ? bands.bands.find((band) => band.id === bands.drawn?.placing) ?? null : null;
  const [here, setHere] = useState(bands.sheetName);
  const [other, setOther] = useState("");
  const [counted, setCounted] = useState<"other" | "here">("other");
  const [refusal, setRefusal] = useState<string | null>(null);
  if (placing) {
    const countedOn = placing.counted === 1 ? `cette feuille (${placing.sides[1].name})` : placing.sides[0].name;
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="bande-commune-placer">
        <span>Bande commune de {placing.sides[0].name} placée sur {placing.sides[1].name}, comptée sur {countedOn}.</span>
        <Button size="xs" className={touch} onClick={() => setRefusal(bands.place())}>Enregistrer la bande</Button>
        <Button size="xs" variant="ghost" className={touch} onClick={bands.cancel}>Annuler</Button>
        {refusal ? <span role="alert" className="text-danger">{refusal}</span> : null}
      </div>
    );
  }
  const otherName = other.trim() || "l’autre feuille";
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setRefusal(bands.declare({ here, other, countedHere: counted === "here" }));
  };
  return (
    <form className="flex flex-col gap-2 text-sm" data-testid="bande-commune-declaration" onSubmit={submit}>
      <p className="font-medium">Déclarer la bande commune</p>
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="flex flex-col gap-1" htmlFor={ids.here}>Cette feuille
          <Input id={ids.here} size="sm" value={here} maxLength={60} onChange={(event) => setHere(event.target.value)} />
        </label>
        <label className="flex flex-col gap-1" htmlFor={ids.other}>Autre feuille du niveau qui dessine aussi cette partie
          <Input id={ids.other} size="sm" value={other} maxLength={60} list={ids.names} placeholder="Z1" autoFocus
            onChange={(event) => setOther(event.target.value)} />
          <datalist id={ids.names}>{bands.knownNames.map((name) => <option key={name} value={name} />)}</datalist>
        </label>
        <label className="flex flex-col gap-1" htmlFor={ids.counted}>La bande est comptée sur
          <NativeSelect id={ids.counted} size="sm" value={counted} onChange={(event) => setCounted(event.target.value as "other" | "here")}>
            <option value="other">{otherName}</option>
            <option value="here">cette feuille ({here.trim() || "ici"})</option>
          </NativeSelect>
        </label>
      </div>
      <p className="text-xs text-foreground-secondary">
        Sur la feuille qui ne la compte pas, la part des tracés du poste dans la bande sort du total, qui le dit ; rien n’est supprimé.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="xs" className={touch}>Enregistrer la bande</Button>
        <Button size="xs" variant="ghost" className={touch} onClick={bands.cancel}>Annuler</Button>
        {refusal ? <span role="alert" className="text-danger">{refusal}</span> : null}
      </div>
    </form>
  );
}
