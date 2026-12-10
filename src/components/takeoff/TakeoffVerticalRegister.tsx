"use client";

import { Fragment, useEffect, useId, useMemo, useState } from "react";
import Link from "next/link";
import { ClipboardCopy, CopyPlus, Plus, Trash2 } from "lucide-react";

import { loadTakeoffVerticalRegisterAction, saveTakeoffVerticalRegisterAction } from "@/app/dashboard/affaires/_actions/takeoff-vertical-register";
import { LeaveImportGuard } from "@/components/products/costing-workbook/LeaveImportGuard";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { CellInput } from "@/components/ui/cell-input";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { RegisterTableScroll } from "@/components/ui/register-card";
import { affaireTakeoffZoneHref } from "@/lib/affaires/hub-panels";
import { TakeoffActionError, unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import {
  addRun, addVertical, duplicateVertical, editableRegister, frenchHeight, frenchMetres, nextVerticalNumber, normalizeVerticalNature, parseVerticalMetres,
  refusedRoutes, registerPayloadBytes, registerQuantities, registerTableText, removeShaft, runCalculation, seriesLabel, setRunEnd, shaftName, storedRoutes, toRegisterPayload, updateRun, updateVertical,
  usedSpellings, VERTICAL_LIMITS, VERTICAL_NATURES, VERTICAL_PAYLOAD_MAX_BYTES, VERTICAL_SERIES_MAX, VERTICAL_TEXT_MAX, verticalBuildings, verticalGroups, verticalLevelName,
  verticalLevelOptions, verticalName, verticalNatureLabel, verticalRegisterIssues, verticalSeriesNames,
  type EditableRegister, type EditableRun, type EditableVertical, type QuantityLine, type RunEnd, type RunQuantities, type StoredVerticalRegister,
  type VerticalLevel,
} from "@/lib/takeoff/vertical-register";
import { RUBRIC_POSTE_SENTENCES } from "@/lib/takeoff/vertical-register-poste";
import { VerticalExportMenu } from "./reperage/VerticalExportMenu";
import { VerticalSendDialog } from "./VerticalSendDialog";
import { cn } from "@/lib/utils";

/** What the last load or save left: its revisions, the payload to compare, and each stored vertical's route. */
type Loaded = { revision: number; stackRevision: number; canWrite: boolean; saved: string; routes: ReadonlyMap<string, string> };
type Notice = { tone: "status" | "alert"; text: string; reload?: boolean };
type Field = "height" | "extra";
/** A removal waiting for the member's confirmation, with what goes with it. */
type Removal = { kind: "vertical"; key: string; title: string; description: string } | { kind: "shaft"; number: number; title: string; description: string };

const OTHER_NATURE = "autre";
const HEIGHT = { min: 0, max: VERTICAL_LIMITS.metres, exclusiveMin: true } as const;
const EXTRA = { min: 0, max: VERTICAL_LIMITS.metres } as const;

/** The select's value for an end: a level's id, « removed » for a level the stack no longer has, or none. */
function endValue(end: RunEnd) {
  return end.level_id ?? (end.label !== null ? "removed" : "");
}

function loadedFrom(stored: StoredVerticalRegister, canWrite: boolean, register: EditableRegister): Loaded {
  return { revision: stored.revision, stackRevision: stored.stack_revision, canWrite, saved: JSON.stringify(toRegisterPayload(register)),
    routes: storedRoutes(register) };
}

function plural(count: number, one: string, many: string) {
  return `${count} ${count > 1 ? many : one}`;
}

/**
 * « Liaisons verticales » of the affaire: the verticals the member declares (EU.1, CS.B1…), grouped by gaine, each cut
 * in tronçons between two levels of the building validated at the cadrage. A tronçon's height comes from the two
 * altitudes, or is typed; its length adds a complement; the slabs it crosses come from the levels' ranks. Each tronçon
 * shows its calculation; the totals (per gaine, then for the affaire) say how many tronçons they leave out and why, and
 * copy as a table. Saved as a whole (« Enregistrer les liaisons verticales »); leaving with changes asks first.
 */
export function TakeoffVerticalRegister({ projectId, projectName, initial, markCounts }: Readonly<{ projectId: string; projectName?: string; markCounts?: Record<string,number>; initial: StoredVerticalRegister & { can_write: boolean } }>) {
  const id = useId();
  const [levels, setLevels] = useState<VerticalLevel[]>(initial.levels);
  const [register, setRegister] = useState<EditableRegister>(() => editableRegister(initial));
  const [loaded, setLoaded] = useState<Loaded>(() => loadedFrom(initial, initial.can_write, editableRegister(initial)));
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<"load" | "save" | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const buildings = useMemo(() => verticalBuildings(levels), [levels]);
  const [adding, setAdding] = useState({ nature: "EU", other: "", number: "", count: "1", shaft: "none", building: buildings[0] ?? "" });
  const [removal, setRemoval] = useState<Removal | null>(null);
  const [opened, setOpened] = useState<string | null>(null);

  const readOnly = !loaded.canWrite;
  const locked = readOnly || busy !== null;
  const dirty = JSON.stringify(toRegisterPayload(register)) !== loaded.saved;
  const options = useMemo(() => verticalLevelOptions(levels), [levels]);
  const byId = useMemo(() => new Map(levels.map((level) => [level.id, level])), [levels]);
  const quantities = useMemo(() => registerQuantities(register, levels), [register, levels]);
  const spellings = useMemo(() => ({ material: usedSpellings(register, "material"), diameter: usedSpellings(register, "diameter") }), [register]);
  const manyBuildings = buildings.length > 1;
  const addingNature = adding.nature === OTHER_NATURE ? normalizeVerticalNature(adding.other) : adding.nature;
  const addingCount = /^\d{1,2}$/u.test(adding.count.trim()) ? Number(adding.count.trim()) : NaN;
  const series = useMemo(() => {
    try {
      return { names: verticalSeriesNames(register, { nature: adding.nature === OTHER_NATURE ? adding.other : adding.nature, number: adding.number, count: addingCount }),
        error: null };
    } catch (error) {
      return { names: [], error: error instanceof RangeError ? error.message : "Ajout impossible." };
    }
  }, [register, adding.nature, adding.other, adding.number, addingCount]);

  // A copy just made is opened for editing: its first choice takes the focus.
  useEffect(() => {
    if (!opened) return;
    document.getElementById(`${id}-first-${opened}`)?.focus();
    setOpened(null);
  }, [opened, id]);

  function show(stored: StoredVerticalRegister, canWrite: boolean) {
    const next = editableRegister(stored);
    setLevels(stored.levels);
    setRegister(next);
    setTexts({});
    setLoaded(loadedFrom(stored, canWrite, next));
  }

  async function load() {
    setBusy("load");
    setNotice(null);
    try {
      const stored = unwrapTakeoffActionResult(await loadTakeoffVerticalRegisterAction(projectId));
      show(stored, stored.can_write);
    } catch (error) {
      setNotice({ tone: "alert", text: error instanceof Error ? error.message : "Impossible de charger les liaisons verticales." });
    } finally {
      setBusy(null);
    }
  }

  // Only the texts of tronçons still in the rubric count: one removed with its vertical no longer blocks a save.
  const runKeys = new Set(register.verticals.flatMap((vertical) => vertical.runs.map((run) => run.key)));
  const invalidTexts = Object.entries(texts).filter(([key, text]) => runKeys.has(key.slice(0, key.lastIndexOf(":"))) && text.trim()
    && parseVerticalMetres(text, key.endsWith(":height") ? HEIGHT : EXTRA) === null);
  const refused = useMemo(() => refusedRoutes(register, levels, loaded.routes), [register, levels, loaded.routes]);
  const issues = [
    ...verticalRegisterIssues(register),
    ...(invalidTexts.length ? ["Une hauteur ou un complément est invalide : saisissez des mètres, deux décimales au plus, par exemple 2,80."] : []),
    ...(refused.size ? [`Tracé à corriger : ${register.verticals.filter((vertical) => refused.has(vertical.key))
      .map((vertical) => `${verticalName(vertical)} (${refused.get(vertical.key)})`).join(", ")}.`] : []),
  ];

  async function save() {
    if (issues.length) {
      setNotice({ tone: "alert", text: issues.join(" ") });
      return;
    }
    const input = { projectId, expectedRevision: loaded.revision, expectedStackRevision: loaded.stackRevision, ...toRegisterPayload(register) };
    if (registerPayloadBytes(input) > VERTICAL_PAYLOAD_MAX_BYTES) {
      setNotice({ tone: "alert", text: "La rubrique est trop volumineuse pour être enregistrée en une fois : raccourcissez des notes, motifs ou matériaux, ou retirez des tronçons." });
      return;
    }
    setBusy("save");
    setNotice(null);
    try {
      const stored = unwrapTakeoffActionResult(await saveTakeoffVerticalRegisterAction(input));
      show(stored, loaded.canWrite);
      setNotice({ tone: "status", text: "Liaisons verticales enregistrées." });
    } catch (error) {
      setNotice({ tone: "alert", text: error instanceof Error ? error.message : "Impossible d’enregistrer les liaisons verticales.",
        reload: error instanceof TakeoffActionError && error.status === 409 });
    } finally {
      setBusy(null);
    }
  }

  /** An editing step the model may refuse (a bound, a name taken): its reason is said, and nothing changes. */
  function attempt(action: () => string | null) {
    try {
      const done = action();
      setNotice(done ? { tone: "status", text: done } : null);
    } catch (error) {
      setNotice({ tone: "alert", text: error instanceof RangeError ? error.message : "Action impossible." });
    }
  }

  function changeVertical(key: string, change: (vertical: EditableVertical) => EditableVertical) {
    setRegister((current) => updateVertical(current, key, change));
  }

  function changeRun(vertical: EditableVertical, key: string, change: (run: EditableRun) => EditableRun) {
    changeVertical(vertical.key, (current) => updateRun(current, key, change));
  }

  function typeMetres(vertical: EditableVertical, run: EditableRun, field: Field, text: string) {
    setTexts((current) => ({ ...current, [`${run.key}:${field}`]: text }));
    const value = text.trim() ? parseVerticalMetres(text, field === "height" ? HEIGHT : EXTRA) : field === "height" ? null : 0;
    if (value === null && text.trim()) return;
    changeRun(vertical, run.key, (current) => field === "height" ? { ...current, typed_height_m: value } : { ...current, extra_length_m: value ?? 0 });
  }

  function add() {
    attempt(() => {
      const shaft = adding.shaft === "none" ? null : adding.shaft === "new" ? "new" as const : Number(adding.shaft);
      const next = addVertical(register, { nature: adding.nature === OTHER_NATURE ? adding.other : adding.nature, number: adding.number, count: addingCount,
        shaft, levels, building: adding.building });
      setRegister(next);
      setAdding((current) => ({ ...current, number: "", count: "1", shaft: shaft === "new" ? String(next.shafts.at(-1)!.number) : current.shaft }));
      return `${seriesLabel(series.names)} ${series.names.length > 1 ? "ajoutées" : "ajoutée"}, à enregistrer.`;
    });
  }

  function duplicate(vertical: EditableVertical) {
    attempt(() => {
      const next = duplicateVertical(register, vertical.key);
      setRegister(next.register);
      setOpened(next.key);
      const copy = next.register.verticals.find((entry) => entry.key === next.key)!;
      return `${verticalName(copy)} créée à partir de ${verticalName(vertical)}, à ajuster puis enregistrer.`;
    });
  }

  function askRemoval(next: Removal) {
    setRemoval(next);
  }

  function confirmRemoval() {
    const pending = removal;
    setRemoval(null);
    if (!pending) return;
    if (pending.kind === "vertical") setRegister((current) => ({ ...current, verticals: current.verticals.filter((entry) => entry.key !== pending.key) }));
    else setRegister((current) => removeShaft(current, pending.number));
  }

  async function copyTable() {
    // The table is built from the last valid values: a field still showing an invalid text would copy a stale quantity.
    if (invalidTexts.length) {
      setNotice({ tone: "alert", text: "Une hauteur ou un complément est invalide : corrigez-le avant de copier le tableau." });
      return;
    }
    try {
      await navigator.clipboard.writeText(registerTableText(register, levels));
      setNotice({ tone: "status", text: "Tableau copié : collez-le dans un tableur, une valeur par colonne." });
    } catch {
      setNotice({ tone: "alert", text: "Le navigateur n’a pas permis la copie. Réessayez depuis cet onglet." });
    }
  }

  const status = busy === "load" ? "Chargement des liaisons verticales…" : busy === "save" ? "Enregistrement des liaisons verticales…"
    : notice?.tone === "status" ? notice.text : "";
  const groupsWithLines = new Map(quantities.groups.map((group) => [group.shaft?.key ?? null, group.lines]));

  return (
    <div className="space-y-6 text-sm">
      <LeaveImportGuard warn={dirty} guardLinks={dirty} title="Quitter sans enregistrer ?"
        description="Les liaisons verticales modifiées depuis le dernier enregistrement seront perdues." />
      <p className="takeoff-prep-note">
        Déclarez les chutes, colonnes montantes et colonnes sèches de l’affaire, rangées par gaine technique. Chaque liaison se découpe en
        tronçons entre deux niveaux du bâtiment : la hauteur vient des altitudes validées au cadrage, ou se saisit quand elles manquent.
      </p>
      <p role="status" className={cn(!status && "sr-only")}>{status}</p>

      {!levels.length && <div className="space-y-1 rounded-card border p-4">
        <p className="font-medium">Aucun niveau du bâtiment enregistré pour cette affaire.</p>
        <p>Les hauteurs se calculent à partir des niveaux validés au cadrage : ouvrez « Niveaux du bâtiment » à l’étape « Ce que je veux mesurer »
          de la préparation du métré. En attendant, saisissez les hauteurs des tronçons à la main.</p>
        <Link className="underline" href={affaireTakeoffZoneHref(projectId, { openOptions: true })}>Ouvrir la préparation du métré</Link>
      </div>}

      <div className="flex flex-wrap items-center gap-2">
        {!readOnly && <Button size="sm" disabled={busy !== null || !dirty} onClick={() => void save()}>
          {busy === "save" ? "Enregistrement…" : "Enregistrer les liaisons verticales"}
        </Button>}
        {markCounts && projectName && <VerticalExportMenu projectId={projectId} projectName={projectName} buildings={buildings}
          revision={loaded.revision} stackRevision={loaded.stackRevision} disabled={dirty || busy !== null || invalidTexts.length > 0} />}
        <VerticalSendDialog projectId={projectId} readOnly={readOnly} disabled={dirty || busy !== null} />
        {register.verticals.length > 0 && <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void copyTable()}>
          <ClipboardCopy aria-hidden="true" /> Copier le tableau
        </Button>}
        {dirty && <span className="typo-data text-muted-foreground">Modifications non enregistrées</span>}
        {!dirty && loaded.revision > 0 && <span className="typo-data text-muted-foreground">Enregistré</span>}
        {readOnly && <span className="text-muted-foreground">Lecture seule : seuls les chiffreurs de l’affaire modifient ses liaisons verticales.</span>}
      </div>
      {notice?.tone === "alert" && <div role="alert" className="space-y-2 text-warning">
        <p>{notice.text}</p>
        {notice.reload && <>
          <p>Vos modifications restent affichées tant que vous ne rechargez pas : recharger la rubrique enregistrée les abandonne.</p>
          <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void load()}>Abandonner mes modifications et recharger</Button>
        </>}
      </div>}

      {!register.verticals.length && <p>Aucune liaison verticale déclarée.{readOnly ? "" : " Ajoutez-en ci-dessous, une à une ou en série."}</p>}

      <datalist id={`${id}-materials`}>{spellings.material.map((value) => <option key={value} value={value} />)}</datalist>
      <datalist id={`${id}-diameters`}>{spellings.diameter.map((value) => <option key={value} value={value} />)}</datalist>

      {verticalGroups(register).filter(({ shaft, verticals }) => shaft || verticals.length).map(({ shaft, verticals }) => {
        const title = shaft ? shaftName(shaft.number) : "Hors gaine";
        const headingId = `${id}-${shaft?.key ?? "hors-gaine"}`;
        const lines = groupsWithLines.get(shaft?.key ?? null) ?? [];
        return <section key={shaft?.key ?? "hors-gaine"} aria-labelledby={headingId} className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id={headingId} className="text-base font-semibold">{title}</h2>
            {shaft && <CellInput aria-label={`Désignation de la gaine ${title}`} className="w-60" value={shaft.label} disabled={locked}
              maxLength={VERTICAL_TEXT_MAX.shaftLabel} placeholder="Désignation (facultative)"
              onChange={(event) => { const label = event.target.value; setRegister((current) => ({ ...current,
                shafts: current.shafts.map((entry) => entry.key === shaft.key ? { ...entry, label } : entry) })); }} />}
            {shaft && !readOnly && <IconButton label={`Retirer la gaine ${title}`} icon={<Trash2 aria-hidden="true" />} disabled={locked}
              onClick={() => askRemoval({ kind: "shaft", number: shaft.number, title: `Retirer la gaine ${title} ?`,
                description: verticals.length
                  ? `${verticals.length > 1 ? `Ses ${verticals.length} liaisons (${verticals.map(verticalName).join(", ")}) restent` : `Sa liaison ${verticalName(verticals[0])} reste`}, hors gaine. Rien n’est enregistré avant « Enregistrer les liaisons verticales ».`
                  : "Elle ne contient aucune liaison. Rien n’est enregistré avant « Enregistrer les liaisons verticales »." })} />}
          </div>
          {!verticals.length && <p className="text-muted-foreground">Aucune liaison dans cette gaine.</p>}
          {verticals.map((vertical) => <Fragment key={vertical.key}>
            {markCounts && vertical.id && <Link className="underline" href={`/dashboard/affaires/${projectId}/takeoff/liaisons-verticales/reperage?vertical=${vertical.id}`}>
              {verticalName(vertical)} · Repérée sur {markCounts[vertical.id]??0} niveau{(markCounts[vertical.id]??0)>1?"x":""}</Link>}
            <VerticalBlock id={id} vertical={vertical} register={register} options={options} byId={byId}
            manyBuildings={manyBuildings} readOnly={readOnly} locked={locked} texts={texts} route={quantities.verticals.get(vertical.key)?.route ?? null}
            refused={refused.has(vertical.key)}
            runs={quantities.verticals.get(vertical.key)?.runs ?? []}
            onVertical={(change) => changeVertical(vertical.key, change)}
            onDuplicate={() => duplicate(vertical)}
            onRemove={() => askRemoval({ kind: "vertical", key: vertical.key, title: `Supprimer la liaison ${verticalName(vertical)} ?`,
              description: `${vertical.runs.length > 1 ? `Ses ${vertical.runs.length} tronçons sont supprimés avec elle.` : vertical.runs.length ? "Son tronçon est supprimé avec elle." : "Elle n’a aucun tronçon."} Rien n’est enregistré avant « Enregistrer les liaisons verticales ».` })}
            onRun={(key, change) => changeRun(vertical, key, change)}
            onMetres={(run, field, text) => typeMetres(vertical, run, field, text)} /></Fragment>)}
          {lines.length > 0 && <QuantityLines label={`Sous-total ${title}`} lines={lines} />}
        </section>;
      })}

      {!readOnly && <fieldset className="space-y-2 rounded-card border p-4" disabled={locked}>
        <legend className="px-1 font-medium">Ajouter une liaison verticale</legend>
        <div className="flex flex-wrap items-end gap-4">
          <label className="space-y-1">
            <span className="block">Nature</span>
            <NativeSelect size="sm" wrapperClassName="w-56" value={adding.nature} onChange={(event) => setAdding((current) => ({ ...current, nature: event.target.value }))}>
              {VERTICAL_NATURES.map((nature) => <option key={nature.code} value={nature.code}>{nature.code} — {nature.label}</option>)}
              <option value={OTHER_NATURE}>Autre code…</option>
            </NativeSelect>
          </label>
          {adding.nature === OTHER_NATURE && <label className="space-y-1">
            <span className="block">Code de la nature</span>
            <Input className="w-28" maxLength={8} value={adding.other} placeholder="GAZ"
              onChange={(event) => setAdding((current) => ({ ...current, other: event.target.value }))} />
          </label>}
          <label className="space-y-1">
            <span className="block">Nombre</span>
            <Input className="w-20" inputMode="numeric" maxLength={2} value={adding.count}
              onChange={(event) => setAdding((current) => ({ ...current, count: event.target.value }))} />
          </label>
          <label className="space-y-1">
            <span className="block">Numéro</span>
            <Input className="w-24" maxLength={6} value={addingCount > 1 ? "" : adding.number} disabled={addingCount > 1}
              placeholder={addingNature ? nextVerticalNumber(register.verticals, addingNature) : ""}
              onChange={(event) => setAdding((current) => ({ ...current, number: event.target.value }))} />
          </label>
          <label className="space-y-1">
            <span className="block">Gaine</span>
            <NativeSelect size="sm" wrapperClassName="w-44" value={adding.shaft} onChange={(event) => setAdding((current) => ({ ...current, shaft: event.target.value }))}>
              <option value="none">Hors gaine</option>
              {[...register.shafts].sort((left, right) => left.number - right.number)
                .map((shaft) => <option key={shaft.key} value={String(shaft.number)}>{shaftName(shaft.number)}</option>)}
              <option value="new">Nouvelle gaine</option>
            </NativeSelect>
          </label>
          {manyBuildings && <label className="space-y-1">
            <span className="block">Bâtiment</span>
            <NativeSelect size="sm" wrapperClassName="w-44" value={adding.building} onChange={(event) => setAdding((current) => ({ ...current, building: event.target.value }))}>
              {buildings.map((building) => <option key={building} value={building}>{building || "Sans nom"}</option>)}
            </NativeSelect>
          </label>}
          <Button size="sm" variant="outline" disabled={!series.names.length} onClick={add}>
            <Plus aria-hidden="true" /> {series.names.length > 1 ? `Ajouter ${series.names.length} liaisons` : "Ajouter la liaison"}
          </Button>
        </div>
        <p className={cn("takeoff-prep-note", series.error && "text-warning")} aria-live="polite">
          {series.error ?? `Ajoutera ${seriesLabel(series.names)}${levels.length > 1 ? ", avec un tronçon proposé du niveau le plus bas au plus haut, à ajuster" : ""}.`}
        </p>
        <p className="takeoff-prep-note">Sans numéro saisi, la liaison prend le numéro proposé ; une série prend les numéros libres suivants ({VERTICAL_SERIES_MAX} au plus).
          Une nature hors de la liste : choisissez « Autre code… ».</p>
      </fieldset>}

      {quantities.lines.length > 0 && <section aria-labelledby={`${id}-totaux`} className="space-y-4">
        <h2 id={`${id}-totaux`} className="text-base font-semibold">Totaux de l’affaire</h2>
        {(quantities.left_out_of_lengths > 0 || quantities.left_out_of_slabs > 0) && <p className="text-warning">
          {plural(quantities.left_out_of_lengths, "tronçon", "tronçons")} hors des longueurs et {quantities.left_out_of_slabs} hors des dalles :
          hauteur ou niveaux à compléter, ou tracé invalide. Chaque ligne dit les siens.
        </p>}
        <QuantityLines label="Totaux de l’affaire par nature, matériau et diamètre" lines={quantities.lines} />
      </section>}
      {/* Lot 2b: how a total reaches the devis, said even before the rubric has one. */}
      <p className="takeoff-prep-note">{RUBRIC_POSTE_SENTENCES.rubricPage}</p>

      <AlertDialog open={removal !== null} onOpenChange={(open) => { if (!open) setRemoval(null); }}>
        <AlertDialogContent>
          <AlertDialogTitle>{removal?.title}</AlertDialogTitle>
          <AlertDialogDescription>{removal?.description}</AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>Garder</AlertDialogCancel>
            <Button variant="danger" onClick={confirmRemoval}>{removal?.kind === "shaft" ? "Retirer la gaine" : "Supprimer la liaison"}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function VerticalBlock({ id, vertical, register, options, byId, manyBuildings, readOnly, locked, texts, route, refused, runs, onVertical, onDuplicate, onRemove, onRun, onMetres }: Readonly<{
  id: string;
  vertical: EditableVertical;
  register: EditableRegister;
  options: VerticalLevel[];
  byId: ReadonlyMap<string, VerticalLevel>;
  manyBuildings: boolean;
  readOnly: boolean;
  locked: boolean;
  texts: Record<string, string>;
  route: string | null;
  /** The route is new or changed: the writer refuses it as it is. */
  refused: boolean;
  runs: RunQuantities[];
  onVertical: (change: (vertical: EditableVertical) => EditableVertical) => void;
  onDuplicate: () => void;
  onRemove: () => void;
  onRun: (key: string, change: (run: EditableRun) => EditableRun) => void;
  onMetres: (run: EditableRun, field: Field, text: string) => void;
}>) {
  const name = verticalName(vertical);
  const nature = verticalNatureLabel(vertical.nature);
  const levelName = (level: VerticalLevel) => manyBuildings ? verticalLevelName(level) : level.level;

  function endSelect(run: EditableRun, side: "bottom" | "top", index: number) {
    const end = run[side];
    const label = `${side === "bottom" ? "Niveau bas" : "Niveau haut"} du tronçon ${index + 1} de ${name}`;
    return <NativeSelect size="sm" aria-label={label} value={endValue(end)} disabled={locked}
      id={index === 0 && side === "bottom" ? `${id}-first-${vertical.key}` : undefined}
      onChange={(event) => { const value = event.target.value; if (value === "removed") return;
        onRun(run.key, (current) => setRunEnd(current, side, value ? byId.get(value) ?? null : null)); }}>
      <option value="">—</option>
      {end.level_id === null && end.label !== null && <option value="removed">{end.label} (niveau retiré)</option>}
      {options.map((level) => <option key={level.id} value={level.id}>{levelName(level)}</option>)}
    </NativeSelect>;
  }

  return <article className="space-y-2 rounded-card border p-4" aria-label={`Liaison ${name}`}>
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="font-semibold">{name}{nature && <span className="font-normal text-muted-foreground"> — {nature}</span>}</h3>
      <NativeSelect size="sm" wrapperClassName="w-40" aria-label={`Gaine de ${name}`} value={vertical.shaft === null ? "none" : String(vertical.shaft)} disabled={locked}
        onChange={(event) => { const value = event.target.value; onVertical((current) => ({ ...current, shaft: value === "none" ? null : Number(value) })); }}>
        <option value="none">Hors gaine</option>
        {[...register.shafts].sort((left, right) => left.number - right.number)
          .map((shaft) => <option key={shaft.key} value={String(shaft.number)}>{shaftName(shaft.number)}</option>)}
      </NativeSelect>
      <CellInput aria-label={`Note de ${name}`} className="w-64" value={vertical.note} disabled={locked} maxLength={VERTICAL_TEXT_MAX.note} placeholder="Note"
        onChange={(event) => { const note = event.target.value; onVertical((current) => ({ ...current, note })); }} />
      {!readOnly && <Button size="sm" variant="ghost" disabled={locked} onClick={onDuplicate}><CopyPlus aria-hidden="true" /> Dupliquer</Button>}
      {!readOnly && <IconButton label={`Supprimer la liaison ${name}`} icon={<Trash2 aria-hidden="true" />} disabled={locked} onClick={onRemove} />}
    </div>
    {route && <p className="text-warning">{refused
      ? `Tracé à corriger avant d’enregistrer (${route}) : ${name} ne peut pas être enregistrée ainsi. Corrigez les niveaux de ses tronçons.`
      : `Tracé invalide (${route}) : les tronçons de ${name} sont hors des totaux. Corrigez leurs niveaux.`}</p>}
    {vertical.runs.length > 0 && <RegisterTableScroll label={`Tronçons de ${name}`}>
      <table className="register-table min-w-[76rem]" data-register="synthese">
        <thead>
          <tr>
            <th scope="col">Tronçon</th>
            <th scope="col">Niveau bas</th>
            <th scope="col">Niveau haut</th>
            <th scope="col">Traverse la dalle haute</th>
            <th scope="col">Hauteur (m)</th>
            <th scope="col">Complément (m)</th>
            <th scope="col">Motif du complément</th>
            <th scope="col">Matériau</th>
            <th scope="col">Diamètre</th>
            <th scope="col">Longueur (m)</th>
            <th scope="col">Dalles</th>
            <th scope="col"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {vertical.runs.map((run, index) => {
            const counted = runs[index];
            const heightText = texts[`${run.key}:height`] ?? (run.typed_height_m === null ? "" : frenchMetres(run.typed_height_m));
            const extraText = texts[`${run.key}:extra`] ?? (run.extra_length_m ? frenchMetres(run.extra_length_m) : "");
            const computed = counted?.height && !counted.height.typed ? counted.height : null;
            const calculation = counted && !route ? runCalculation(run, byId, counted) : null;
            const of = `du tronçon ${index + 1} de ${name}`;
            return <tr key={run.key}>
              <th scope="row" className="font-medium">{index + 1}</th>
              <td>{endSelect(run, "bottom", index)}</td>
              <td>{endSelect(run, "top", index)}</td>
              <td><input type="checkbox" className="size-4" aria-label={`Le tronçon ${index + 1} de ${name} traverse la dalle haute`}
                checked={run.crosses_top_slab} disabled={locked}
                onChange={(event) => { const crosses = event.target.checked; onRun(run.key, (current) => ({ ...current, crosses_top_slab: crosses })); }} /></td>
              <td className="whitespace-normal">
                <CellInput aria-label={`Hauteur saisie ${of}`} inputMode="decimal" value={heightText} disabled={locked}
                  aria-invalid={Boolean(heightText.trim()) && parseVerticalMetres(heightText, HEIGHT) === null || undefined}
                  placeholder={computed ? frenchHeight(computed.mm) : "À saisir"} onChange={(event) => onMetres(run, "height", event.target.value)} />
                <span className="block text-xs text-muted-foreground">
                  {counted?.height?.typed ? "saisie" : computed ? `calculée${computed.hint ? ` — ${computed.hint}` : ""}` : "à compléter"}
                </span>
              </td>
              <td><CellInput aria-label={`Complément ${of}`} inputMode="decimal" value={extraText} disabled={locked} placeholder="0,00"
                aria-invalid={Boolean(extraText.trim()) && parseVerticalMetres(extraText, EXTRA) === null || undefined}
                onChange={(event) => onMetres(run, "extra", event.target.value)} /></td>
              <td><CellInput aria-label={`Motif du complément ${of}`} value={run.extra_note} disabled={locked} maxLength={VERTICAL_TEXT_MAX.extraNote}
                placeholder="Raccordement, dévoiement…"
                onChange={(event) => { const extra_note = event.target.value; onRun(run.key, (current) => ({ ...current, extra_note })); }} /></td>
              <td><CellInput aria-label={`Matériau ${of}`} list={`${id}-materials`} value={run.material} disabled={locked} maxLength={VERTICAL_TEXT_MAX.material}
                placeholder="PVC, fonte…"
                onChange={(event) => { const material = event.target.value; onRun(run.key, (current) => ({ ...current, material })); }} /></td>
              <td><CellInput aria-label={`Diamètre ${of}`} list={`${id}-diameters`} value={run.diameter} disabled={locked} maxLength={VERTICAL_TEXT_MAX.diameter}
                placeholder="100"
                onChange={(event) => { const diameter = event.target.value; onRun(run.key, (current) => ({ ...current, diameter })); }} /></td>
              <td className="whitespace-normal" data-quantity="longueur">
                {counted?.length !== null && counted?.length !== undefined && !route
                  ? <span className="typo-data">{frenchMetres(counted.length)}</span>
                  : <span className="text-warning">À compléter{counted?.missing.length ? ` : ${counted.missing.join(", ")}` : ""}</span>}
                {calculation && <span className="block text-xs text-muted-foreground" data-calculation="">{calculation}</span>}
              </td>
              <td className="typo-data" data-quantity="dalles">{counted?.slabs ?? "—"}</td>
              <td>{!readOnly && <IconButton label={`Supprimer le tronçon ${index + 1} de ${name}`} icon={<Trash2 aria-hidden="true" />} disabled={locked}
                onClick={() => onVertical((current) => ({ ...current, runs: current.runs.filter((entry) => entry.key !== run.key) }))} />}</td>
            </tr>;
          })}
        </tbody>
      </table>
    </RegisterTableScroll>}
    {!readOnly && <Button size="sm" variant="ghost" disabled={locked || vertical.runs.length >= VERTICAL_LIMITS.runsPerVertical}
      onClick={() => onVertical(addRun)}><Plus aria-hidden="true" /> Ajouter un tronçon</Button>}
  </article>;
}

/** Lines of totals: per nature, material and diameter, the verticals, the length, the slabs, and what each leaves out. */
function QuantityLines({ label, lines }: Readonly<{ label: string; lines: QuantityLine[] }>) {
  return <RegisterTableScroll label={label}>
    <table className="register-table min-w-[48rem]" data-register="synthese">
      <caption className="text-start font-medium">{label}</caption>
      <thead><tr>
        <th scope="col">Nature</th><th scope="col">Matériau</th><th scope="col">Diamètre</th><th scope="col">Liaisons</th><th scope="col">Longueur (m)</th>
        <th scope="col">Dalles traversées</th><th scope="col">Tronçons à compléter</th>
      </tr></thead>
      <tbody>
        {lines.map((line) => <tr key={line.key}>
          <th scope="row">{line.nature}</th><td>{line.material}</td><td>{line.diameter}</td>
          <td className="typo-data">{line.verticals}</td>
          <td className="typo-data">{frenchMetres(line.length_m)}</td>
          <td className="typo-data">{line.slabs}</td>
          <td className={cn("whitespace-normal", (line.left_out_of_length || line.left_out_of_slabs) > 0 && "text-warning")}>
            {line.left_out_of_length || line.left_out_of_slabs
              ? `${plural(line.left_out_of_length, "hors longueur", "hors longueur")}, ${line.left_out_of_slabs} hors dalles` : "aucun"}
          </td>
        </tr>)}
      </tbody>
    </table>
  </RegisterTableScroll>;
}
