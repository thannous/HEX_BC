"use client";

import { Fragment, useId, useState } from "react";
import { ArrowDown, ArrowUp, Trash2, X } from "lucide-react";

import {
  loadTakeoffLevelStackAction, readTakeoffLevelsAction, saveTakeoffLevelStackAction,
} from "@/app/dashboard/affaires/_actions/takeoff-level-stack";
import { Button } from "@/components/ui/button";
import { CellInput } from "@/components/ui/cell-input";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { RegisterTableScroll } from "@/components/ui/register-card";
import { actionErrorMessage } from "@/lib/http/action-refusal";
import { TakeoffActionError, unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import type { LevelAltitudeNature } from "@/lib/takeoff/level-altitudes";
import {
  addLevel, addLevelRun, changeLevelAltitudeMeta, chooseLevelVariant, correctLevelAltitude, keepReadingsAsValues, levelHeight, levelPageKey,
  levelStackIssues, mergeProposalIntoStack, moveLevel, needsLevelProposal, parseLevelAltitude, renameLevel, setLevelBuilding,
  storedLevelStack, toLevelStackPayload, unattributedReadings, type EditableLevel, type LevelReadingOutcome, type LevelSheet,
  type LevelVariant, type StoredLevelStack,
} from "@/lib/takeoff/level-stack";
import { cn } from "@/lib/utils";

const NATURES: Array<[LevelAltitudeNature, string]> = [["fini", "Fini"], ["brut", "Brut"], ["unknown", "À préciser"]];

function metres(value: number) {
  return value.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 3 });
}

function altitudeText(level: EditableLevel) {
  return level.altitude_m === null ? "" : metres(level.altitude_m);
}

function sheetLabel(sheet: Pick<LevelSheet, "document_name" | "page" | "plan_revision">) {
  return `${sheet.document_name} · p. ${sheet.page}${sheet.plan_revision ? ` · ind. ${sheet.plan_revision}` : ""}`;
}

function levelName(level: EditableLevel) {
  return level.building ? `${level.level} (${level.building})` : level.level;
}

/** A notice: a status (in the permanent live region) or an alert, with the way out it offers. */
type Notice = { tone: "status" | "alert"; text: string; reload?: boolean; expired?: boolean };

const READING_EXPIRED = "La lecture des niveaux a expiré (elle vaut deux heures). Relisez les plans du dossier, ou gardez ces altitudes comme valeurs saisies.";

function retained(level: EditableLevel, variant: LevelVariant) {
  return !level.conflict && level.altitude_source === "reading" && level.altitude_m === variant.altitude_m
    && level.altitude_nature === variant.altitude_nature && level.altitude_datum === variant.altitude_datum;
}

/**
 * « Niveaux du bâtiment » of the cadrage: the levels of each building, from the top down, with their altitudes read
 * on the plans (« Lire les niveaux du dossier ») and validated by the member. Like the sheets' scales, a disclosure
 * with a table the member corrects; unlike them, the stack is saved on its own (« Enregistrer les niveaux »), outside
 * the preparation: it never changes what the launch needs nor its confirmations. Opened, it shows the stored stack
 * without reading the plans again.
 */
export function TakeoffBuildingLevels({ projectId, disabled = false }: Readonly<{ projectId: string; disabled?: boolean }>) {
  const id = useId();
  const [loaded, setLoaded] = useState<{ revision: number; canWrite: boolean; saved: string; stored: EditableLevel[] } | null>(null);
  const [levels, setLevels] = useState<EditableLevel[]>([]);
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<"load" | "read" | "save" | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [reading, setReading] = useState<LevelReadingOutcome | null>(null);
  const [manyBuildings, setManyBuildings] = useState(false);
  const [newLevel, setNewLevel] = useState({ building: "", label: "" });
  const [run, setRun] = useState({ building: "", from: "", to: "", standsFor: "" });

  const readOnly = disabled || !loaded?.canWrite;
  // While loading, reading or saving, nothing changes on screen: what the answer brings back would replace it.
  const locked = readOnly || busy !== null;
  const payloadOf = (next: EditableLevel[]) => JSON.stringify(toLevelStackPayload(next));
  const dirty = loaded !== null && payloadOf(levels) !== loaded.saved;

  function show(stack: StoredLevelStack, canWrite: boolean) {
    const next = storedLevelStack(stack);
    setLevels(next);
    setTexts({});
    // The stored stack replaces what was on screen: the reading that led to it is spent.
    setReading(null);
    setLoaded({ revision: stack.revision, canWrite, saved: payloadOf(next), stored: next });
    setManyBuildings(next.some((level) => level.building !== ""));
  }

  async function load() {
    setBusy("load");
    setNotice(null);
    try {
      const stack = unwrapTakeoffActionResult(await loadTakeoffLevelStackAction(projectId));
      show(stack, stack.can_write);
    } catch (error) {
      setNotice({ tone: "alert", text: actionErrorMessage(error, "Impossible de charger les niveaux du bâtiment.") });
    } finally {
      setBusy(null);
    }
  }

  async function read() {
    setBusy("read");
    setNotice(null);
    try {
      const outcome = unwrapTakeoffActionResult(await readTakeoffLevelsAction(projectId));
      setReading(outcome);
      setLevels((current) => mergeProposalIntoStack(current, outcome.levels).levels);
      setTexts({});
      if (!outcome.sheets) {
        setNotice({ tone: "alert", text: outcome.unread.length ? "Aucune feuille n’a pu être lue. Vérifiez les plans listés ci-dessous, ou saisissez les niveaux à la main."
          : "Aucune feuille de plan à lire : retenez des plans à l’étape « Documents », ou saisissez les niveaux à la main." });
      } else if (!outcome.sheets_with_altitude) {
        setNotice({ tone: "alert", text: `${outcome.sheets} feuille(s) lue(s), aucune altitude de niveau trouvée. Saisissez les altitudes relevées sur une coupe ou un autre plan.` });
      } else {
        setNotice({ tone: "status", text: `${outcome.sheets} feuille(s) lue(s), ${outcome.sheets_with_altitude} avec une altitude. Vérifiez les niveaux, puis enregistrez-les.` });
      }
    } catch (error) {
      setNotice({ tone: "alert", text: actionErrorMessage(error, "Impossible de lire les niveaux du dossier.") });
    } finally {
      setBusy(null);
    }
  }

  const invalidTexts = Object.entries(texts).filter(([key, text]) => text.trim() && parseLevelAltitude(text) === null
    && levels.some((level) => level.key === key));
  const issues = [
    ...levelStackIssues(levels),
    ...invalidTexts.map(([key]) => `Altitude invalide pour ${levelName(levels.find((level) => level.key === key) as EditableLevel)} : saisissez des mètres, par exemple 34,35.`),
  ];

  async function save() {
    if (!loaded) return;
    if (issues.length) {
      setNotice({ tone: "alert", text: issues.join(" ") });
      return;
    }
    // A live reading's proposal always goes with the save; an expired one matters only when the save needs it.
    const live = reading && Date.parse(reading.expires_at) > Date.now() ? reading : null;
    if (!live && needsLevelProposal(levels, loaded.stored)) {
      setNotice({ tone: "alert", text: READING_EXPIRED, expired: true });
      return;
    }
    setBusy("save");
    setNotice(null);
    try {
      const stored = unwrapTakeoffActionResult(await saveTakeoffLevelStackAction({
        projectId, expectedRevision: loaded.revision, proposalId: live?.proposal_id ?? null, levels: toLevelStackPayload(levels),
      }));
      show(stored, loaded.canWrite);
      setNotice({ tone: "status", text: "Niveaux enregistrés." });
    } catch (error) {
      const code = error instanceof TakeoffActionError && error.status === 409 ? error.code : null;
      setNotice({ tone: "alert", text: actionErrorMessage(error, "Impossible d’enregistrer les niveaux du bâtiment."),
        reload: code === "CONFLICT", expired: code === "TAKEOFF_LEVEL_READING_EXPIRED" });
    } finally {
      setBusy(null);
    }
  }

  function update(key: string, change: (level: EditableLevel) => EditableLevel) {
    setLevels((current) => current.map((level) => level.key === key ? change(level) : level));
  }

  /** The altitude is now the level's own, not the text the member typed. */
  function forgetText(key: string) {
    setTexts((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  function typeAltitude(level: EditableLevel, text: string) {
    setTexts((current) => ({ ...current, [level.key]: text }));
    if (!text.trim() || parseLevelAltitude(text) !== null) update(level.key, (current) => correctLevelAltitude(current, text));
  }

  function attempt(action: () => void) {
    try {
      action();
      setNotice(null);
    } catch (error) {
      setNotice({ tone: "alert", text: error instanceof RangeError ? error.message : "Action impossible." });
    }
  }

  // The sheets a typed value may name: those the reading saw, and those the stack links.
  const knownSheets = new Map<string, LevelSheet>();
  for (const level of levels) for (const plan of level.plans) knownSheets.set(levelPageKey(plan), plan);
  for (const level of reading?.levels ?? []) for (const variant of level.variants) for (const proof of variant.proofs) knownSheets.set(levelPageKey(proof), proof);
  const standing = levels.filter((level) => level.plans.some((plan) => plan.basis === "printed"));
  const unattributed = reading ? unattributedReadings(levels, reading.levels) : [];
  const status = busy === "load" ? "Chargement des niveaux…" : busy === "read" ? "Lecture des feuilles de plan, cela peut prendre une minute…"
    : busy === "save" ? "Enregistrement des niveaux…" : notice?.tone === "status" ? notice.text : "";
  const columns = manyBuildings ? 8 : 7;

  return (
    <details className="space-y-2 text-sm" onToggle={(event) => { if (event.currentTarget.open && !loaded && busy === null) void load(); }}>
      <summary className="min-h-11 cursor-pointer py-2 font-medium sm:min-h-0">Niveaux du bâtiment</summary>
      <p className="takeoff-prep-note">Les altitudes lues sur les plans, du niveau le plus haut au plus bas. Vérifiez-les, complétez les niveaux sans plan, puis enregistrez : la pile sert aux liaisons verticales, pas au lancement du métré.</p>
      {/* One live region, always present, for what loading, reading and saving say. */}
      <p role="status" className={cn(!status && "sr-only")}>{status}</p>
      {loaded && <>
        <div className="flex flex-wrap items-center gap-2">
          {!readOnly && <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void read()}>
            {busy === "read" ? "Lecture des plans…" : "Lire les niveaux du dossier"}
          </Button>}
          {!readOnly && <Button size="sm" disabled={busy !== null || !dirty} onClick={() => void save()}>
            {busy === "save" ? "Enregistrement…" : "Enregistrer les niveaux"}
          </Button>}
          {dirty && <span className="typo-data text-muted-foreground">Modifications non enregistrées</span>}
          {!dirty && loaded.revision > 0 && <span className="typo-data text-muted-foreground">Enregistré</span>}
        </div>
        {notice?.tone === "alert" && <div role="alert" className="space-y-2 text-warning">
          <p>{notice.text}</p>
          {notice.reload && <>
            <p>Vos modifications restent affichées tant que vous ne rechargez pas : recharger la pile enregistrée les abandonne.</p>
            <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void load()}>Abandonner mes modifications et recharger</Button>
          </>}
          {notice.expired && <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void read()}>Relire les plans du dossier</Button>
            <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => {
              setLevels(keepReadingsAsValues(levels, loaded.stored));
              setTexts({});
              setReading(null);
              setNotice({ tone: "status", text: "Les altitudes lues sont gardées comme valeurs saisies ; les plans que la pile enregistrée ne liait pas sont retirés. Enregistrez les niveaux." });
            }}>Garder ces altitudes comme valeurs saisies</Button>
          </div>}
        </div>}
        {unattributed.length > 0 && <p className="text-warning">
          Altitudes lues non attribuées : {unattributed.join(", ")}. Plusieurs bâtiments ont ce niveau : saisissez l’altitude dans le bâtiment voulu.
        </p>}
        {reading && reading.unread.length > 0 && <div className="space-y-1">
          <p className="font-medium">Feuilles non lues</p>
          <ul className="list-disc space-y-1 ps-4">
            {reading.unread.map((sheet, index) => <li key={index}>{sheet.document_name}{sheet.page ? ` · p. ${sheet.page}` : ""} — {sheet.reason}</li>)}
          </ul>
          <p className="takeoff-prep-note">Vérifiez ces plans dans le dossier, ou saisissez les altitudes de leurs niveaux.</p>
        </div>}
        {!levels.length && busy === null && <p>Aucun niveau enregistré. {readOnly ? "" : "Lisez les niveaux du dossier, ou ajoutez-les ci-dessous."}</p>}
        {!readOnly && <label className="flex min-h-11 items-center gap-2 sm:min-h-0">
          <input type="checkbox" className="size-4" checked={manyBuildings} disabled={locked || manyBuildings && new Set(levels.map((level) => level.building)).size > 1}
            onChange={(event) => {
              setManyBuildings(event.target.checked);
              if (!event.target.checked) setLevels((current) => current.map((level) => setLevelBuilding(level, "")));
            }} />
          Plusieurs bâtiments
        </label>}
        {levels.length > 0 && <RegisterTableScroll label="Niveaux du bâtiment">
          <table className="register-table min-w-[56rem]" data-register="synthese">
            <thead>
              <tr>
                {manyBuildings && <th scope="col">Bâtiment</th>}
                <th scope="col">Niveau</th>
                <th scope="col">Altitude (m)</th>
                <th scope="col">Nature</th>
                <th scope="col">Référentiel</th>
                <th scope="col">Lu sur</th>
                <th scope="col">Plans du niveau</th>
                <th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {levels.map((level, index) => {
                const lower = levels[index + 1];
                const height = lower && lower.building === level.building ? levelHeight(level, lower) : null;
                const name = levelName(level);
                const text = texts[level.key] ?? altitudeText(level);
                const invalid = Boolean(text.trim()) && parseLevelAltitude(text) === null;
                return <Fragment key={level.key}>
                  <tr>
                    {manyBuildings && <td><CellInput aria-label={`Bâtiment du niveau ${name}`} value={level.building} disabled={locked} maxLength={40}
                      onChange={(event) => { const value = event.target.value; update(level.key, (current) => setLevelBuilding(current, value)); }} /></td>}
                    <th scope="row" className="font-medium">
                      <CellInput aria-label={`Nom du niveau ${name}`} value={level.level} disabled={locked} maxLength={40}
                        onChange={(event) => { const value = event.target.value; update(level.key, (current) => renameLevel(current, value)); }} />
                    </th>
                    <td>
                      <CellInput aria-label={`Altitude du niveau ${name}`} aria-invalid={invalid || undefined} inputMode="decimal" value={text} disabled={locked}
                        placeholder="À saisir" onChange={(event) => typeAltitude(level, event.target.value)} />
                    </td>
                    <td>
                      <NativeSelect size="sm" aria-label={`Nature de l’altitude du niveau ${name}`} value={level.altitude_nature} disabled={locked}
                        onChange={(event) => update(level.key, (current) => changeLevelAltitudeMeta(current, { nature: event.target.value as LevelAltitudeNature }))}>
                        {NATURES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                      </NativeSelect>
                    </td>
                    <td>
                      <CellInput aria-label={`Référentiel de l’altitude du niveau ${name}`} value={level.altitude_datum ?? ""} disabled={locked} maxLength={20}
                        placeholder="—" onChange={(event) => update(level.key, (current) => changeLevelAltitudeMeta(current, { datum: event.target.value }))} />
                    </td>
                    <td className="whitespace-normal">
                      <Origin level={level} name={name} readOnly={readOnly} locked={locked} sheets={[...knownSheets.values()]}
                        onChange={(change) => update(level.key, change)}
                        onChoose={(index) => { update(level.key, (current) => chooseLevelVariant(current, index)); forgetText(level.key); }} />
                    </td>
                    <td className="whitespace-normal">
                      {level.plans.length ? <ul className="space-y-1">
                        {level.plans.map((plan) => <li key={levelPageKey(plan)} className="flex items-center gap-1">
                          <span>{plan.basis === "stands_for" ? "Vaut pour : " : ""}{sheetLabel(plan)}{plan.zone ? ` · ${plan.zone}` : ""}</span>
                          {!readOnly && <IconButton size="icon-xs" label={`Retirer ${sheetLabel(plan)} des plans du niveau ${name}`} icon={<X aria-hidden="true" />} disabled={locked}
                            onClick={() => update(level.key, (current) => ({ ...current, plans: current.plans.filter((other) => levelPageKey(other) !== levelPageKey(plan)) }))} />}
                        </li>)}
                      </ul> : <span className="text-muted-foreground">Aucun plan</span>}
                    </td>
                    <td>
                      {!readOnly && <div className="flex items-center gap-1">
                        <IconButton label={`Monter le niveau ${name}`} icon={<ArrowUp aria-hidden="true" />} disabled={locked || index === 0 || levels[index - 1].building !== level.building}
                          onClick={() => setLevels((current) => moveLevel(current, level.key, "up"))} />
                        <IconButton label={`Descendre le niveau ${name}`} icon={<ArrowDown aria-hidden="true" />} disabled={locked || !lower || lower.building !== level.building}
                          onClick={() => setLevels((current) => moveLevel(current, level.key, "down"))} />
                        {level.plans.some((plan) => plan.basis === "printed") && <Button size="sm" variant="ghost" disabled={locked}
                          aria-label={`Étage courant… depuis la feuille du niveau ${name}`} onClick={() => { setRun({ building: level.building, from: "", to: "", standsFor: level.key }); document.getElementById(`${id}-run-from`)?.focus(); }}>
                          Étage courant…
                        </Button>}
                        <IconButton label={`Supprimer le niveau ${name}`} icon={<Trash2 aria-hidden="true" />} disabled={locked}
                          onClick={() => setLevels((current) => current.filter((other) => other.key !== level.key))} />
                      </div>}
                    </td>
                  </tr>
                  {height && <tr className="text-muted-foreground">
                    <td colSpan={columns} className="py-1 text-xs">
                      Hauteur de {lower.level} à {level.level} : {metres(height.value)} m{height.note ? ` — ${height.note}` : ""}
                    </td>
                  </tr>}
                </Fragment>;
              })}
            </tbody>
          </table>
        </RegisterTableScroll>}
        {!readOnly && <div className="grid gap-4 sm:grid-cols-2">
          <fieldset className="space-y-2">
            <legend className="font-medium">Ajouter un niveau</legend>
            <div className="flex flex-wrap items-end gap-2">
              {manyBuildings && <label className="space-y-1"><span className="block">Bâtiment</span>
                <Input size="sm" className="w-28" disabled={locked} value={newLevel.building} maxLength={40} onChange={(event) => setNewLevel({ ...newLevel, building: event.target.value })} /></label>}
              <label className="space-y-1"><span className="block">Niveau</span>
                <Input size="sm" className="w-32" disabled={locked} value={newLevel.label} maxLength={40} placeholder="Ex. R+3" onChange={(event) => setNewLevel({ ...newLevel, label: event.target.value })} /></label>
              <Button size="sm" variant="outline" disabled={locked || !newLevel.label.trim()} onClick={() => attempt(() => {
                setLevels(addLevel(levels, manyBuildings ? newLevel.building.trim() : "", newLevel.label));
                setNewLevel({ ...newLevel, label: "" });
              })}>Ajouter le niveau</Button>
            </div>
          </fieldset>
          <fieldset className="space-y-2">
            <legend className="font-medium">Ajouter des étages courants</legend>
            <p className="takeoff-prep-note">Les niveaux sans feuille de plan, de R+2 à R+6 par exemple. Leur altitude reste à saisir : la feuille qui vaut pour eux ne la leur donne pas.</p>
            <div className="flex flex-wrap items-end gap-2">
              <label className="space-y-1"><span className="block">De</span>
                <Input id={`${id}-run-from`} size="sm" className="w-20" disabled={locked} value={run.from} placeholder="R+2" onChange={(event) => setRun({ ...run, from: event.target.value })} /></label>
              <label className="space-y-1"><span className="block">À</span>
                <Input size="sm" className="w-20" disabled={locked} value={run.to} placeholder="R+6" onChange={(event) => setRun({ ...run, to: event.target.value })} /></label>
              <label className="space-y-1"><span className="block">Plan qui vaut pour eux</span>
                <NativeSelect size="sm" wrapperClassName="w-44" disabled={locked} value={run.standsFor} onChange={(event) => {
                  const level = levels.find((other) => other.key === event.target.value);
                  setRun({ ...run, standsFor: event.target.value, building: level?.building ?? run.building });
                }}>
                  <option value="">Aucun</option>
                  {standing.map((level) => <option key={level.key} value={level.key}>Feuille du niveau {levelName(level)}</option>)}
                </NativeSelect></label>
              <Button size="sm" variant="outline" disabled={locked || !run.from.trim() || !run.to.trim()} onClick={() => attempt(() => {
                setLevels(addLevelRun(levels, { building: manyBuildings ? run.building : "", from: run.from, to: run.to, standsFor: run.standsFor || undefined }));
                setRun({ building: run.building, from: "", to: "", standsFor: "" });
              })}>Ajouter les niveaux</Button>
            </div>
          </fieldset>
        </div>}
        {readOnly && !disabled && <p className="takeoff-prep-note">Seuls les chiffreurs de l’affaire modifient ses niveaux.</p>}
      </>}
      {!loaded && notice?.tone === "alert" && <p role="alert" className="text-warning">{notice.text}</p>}
    </details>
  );
}

/** Where the altitude comes from: the line read, the drawing a typed value was taken from, or the readings to choose. */
function Origin({ level, name, readOnly, locked, sheets, onChange, onChoose }: Readonly<{
  level: EditableLevel; name: string; readOnly: boolean; locked: boolean; sheets: LevelSheet[];
  onChange: (change: (level: EditableLevel) => EditableLevel) => void; onChoose: (variant: number) => void;
}>) {
  const referenceKey = level.reference?.source_kind ? `${level.reference.source_kind}|${level.reference.source_id}|${level.reference.page ?? ""}` : level.reference ? "other" : "";
  const choices = level.variants.length > 1 || level.conflict;
  return <div className="space-y-1">
    {level.altitude_source === "reading" && level.proof && <p title={level.proof.text}>{sheetLabel(level.proof)}<span className="block text-xs text-muted-foreground">« {level.proof.text} »</span></p>}
    {level.read_on && <p className="text-xs text-warning">Lu sur la feuille {level.read_on === "?" ? "d’un autre niveau" : `du niveau ${level.read_on}`}</p>}
    {level.conflict && <p className="text-warning">Altitudes différentes lues : choisissez.</p>}
    {choices && <ul className="space-y-1">
      {level.variants.map((variant, index) => <li key={index}>
        <Button size="sm" variant="ghost" disabled={locked} aria-pressed={retained(level, variant)}
          onClick={() => onChoose(index)}>
          Retenir {metres(variant.altitude_m)} m · {variant.altitude_nature}{variant.altitude_datum ? ` · ${variant.altitude_datum}` : ""} ({variant.proofs.length} {variant.proofs.length > 1 ? "feuilles" : "feuille"}){" "}
          <span className="sr-only">pour le niveau {name}</span>
        </Button>
      </li>)}
    </ul>}
    {level.altitude_source === "value" && <>
      <p>Valeur saisie</p>
      {!readOnly ? <NativeSelect size="sm" aria-label={`Plan d’où vient l’altitude du niveau ${name}`} value={referenceKey} disabled={locked} onChange={(event) => {
        const value = event.target.value;
        const sheet = sheets.find((entry) => `${entry.source_kind}|${entry.source_id}|${entry.page}` === value);
        onChange((current) => ({ ...current, reference: sheet
          ? { source_kind: sheet.source_kind, source_id: sheet.source_id, page: sheet.page, document_name: sheet.document_name }
          : value === "other" ? { document_name: current.reference?.document_name ?? "Autre document" } : null }));
      }}>
        <option value="">Plan non précisé</option>
        {sheets.map((sheet) => <option key={levelPageKey(sheet)} value={`${sheet.source_kind}|${sheet.source_id}|${sheet.page}`}>{sheetLabel(sheet)}</option>)}
        {level.reference?.source_kind && !sheets.some((sheet) => sheet.source_id === level.reference?.source_id && sheet.page === level.reference.page)
          && <option value={referenceKey}>{level.reference.document_name}{level.reference.page ? ` · p. ${level.reference.page}` : ""}</option>}
        <option value="other">Autre document…</option>
      </NativeSelect> : level.reference ? <p className="text-xs text-muted-foreground">Pris sur {level.reference.document_name}</p> : null}
      {!readOnly && referenceKey === "other" && <CellInput aria-label={`Document d’où vient l’altitude du niveau ${name}`} maxLength={500} disabled={locked}
        value={level.reference?.document_name ?? ""} placeholder="Ex. Coupe AA"
        onChange={(event) => { const value = event.target.value; onChange((current) => ({ ...current, reference: { document_name: value.trim() ? value : "Autre document" } })); }} />}
    </>}
    {level.altitude_source === "unknown" && !level.conflict && <p className="text-muted-foreground">Altitude à saisir</p>}
  </div>;
}
