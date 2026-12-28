"use client";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { confirmDetectedVerticals, loadReperage } from "@/app/dashboard/affaires/_actions/takeoff-reperage";
import { loadTakeoffVerticalRegisterAction } from "@/app/dashboard/affaires/_actions/takeoff-vertical-register";
import { unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import { pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import {
  frenchMetres,
  normalizeVerticalNature,
  normalizeVerticalNumber,
  type StoredVerticalRegister,
} from "@/lib/takeoff/vertical-register";
import { detectionResult } from "@/lib/takeoff/reperage/detection-model";
import {
  chainPassages,
  markRadiusPt,
  OFFSET_LIMIT_M,
  STRAIGHT_LIMIT_M,
  type LocatedPassage,
  type PassageChain,
} from "@/lib/takeoff/reperage/chain-passages";
import { chainRisers, riserMetres, riserSpec, type RiserChain } from "@/lib/takeoff/reperage/chain-risers";
import { giveNumbers, numberRisers, riserEntries, riserHeights, sharedSpots, type RiserEntry } from "@/lib/takeoff/reperage/riser-register";
import {
  calageOf,
  identity,
  pageKey,
  referenceOf,
  stamp,
  type Level,
  type Page,
  type Reperage,
} from "@/lib/takeoff/reperage/model";
import type { Point } from "@/lib/takeoff/reperage/frame";
import { DetectedRisers } from "./DetectedRisers";

export type DetectionOverlay = { point: Point; name: string };
type Props = {
  project: string;
  data: Reperage;
  level: Level;
  plan: Page;
  busy: boolean;
  run: (action: () => Promise<void>) => void;
  reload: () => Promise<void>;
  received: (data: Reperage | null) => void;
  children: (overlay: DetectionOverlay[], panel: ReactNode) => ReactNode;
};
type Suggestion = (PassageChain | RiserChain) & {
  // A manual edit preserves the reading and viewport, but requires a fresh selection.
  checkedAgainst: Reperage | null;
  note: string | null;
  key: number;
  /** Its number is a free one the detection gave, not one read, typed or already in the rubric. */
  given: boolean;
};
const isRiser = <C extends PassageChain>(c: C): c is C & RiserChain => "runs" in c;
/** A circle with a single tag: nothing to count, shown on demand. */
const single = (c: PassageChain | RiserChain) => isRiser(c) && !c.runs.length;
const total = (entries: RiserEntry[]) => entries.reduce((sum, { runs }) => sum + riserMetres(runs), 0);
const unique = (values: (string | null)[]) => {
  const seen = [...new Set(values.filter(Boolean))];
  return seen.length === 1 ? seen[0] : null;
};
const offsetCount = (n: number) => n + (n > 1 ? " dévoiements" : " dévoiement");

function describe(c: Suggestion, data: Reperage) {
  const name = c.number ? c.nature + "." + c.number : c.nature;
  const vertical = data.verticals.find((v) => v.name === name);
  const scale = referenceOf(data, c.passages[0].level.building)?.frame_denominator ?? null;
  const stale = c.passages.some((p) => {
    const current = calageOf(data, p.level, p.calage);
    return (
      current?.revision !== p.calage.revision ||
      current.id !== p.calage.id ||
      current.review ||
      current.status !== "validated"
    );
  });
  const marks = c.passages.map((p) => {
    const levelMarks = data.marks.filter(
      (m) => m.level_id === p.level.id && m.frame_id === referenceOf(data, p.level.building)?.id && !m.replace,
    );
    const distance = (m: (typeof levelMarks)[number]) => Math.hypot(m.x - p.framePoint.x, m.y - p.framePoint.y);
    const nearby = levelMarks
      .filter((m) => distance(m) <= markRadiusPt(scale))
      .sort((a, b) => distance(a) - distance(b));
    const same = nearby.find((m) => m.vertical_id === vertical?.id);
    const other = nearby.find((m) => m.vertical_id !== vertical?.id);
    const occupied =
      !same &&
      ((!!other && distance(other) <= markRadiusPt(scale, true)) ||
        (!!vertical && data.marks.some((m) => m.level_id === p.level.id && m.vertical_id === vertical.id)));
    return {
      same,
      other: other && data.verticals.find((v) => v.id === other.vertical_id)?.name,
      occupied,
    };
  });
  const points = c.passages.map((passage, i) => marks[i].same ?? passage.framePoint);
  const gaps = points
    .slice(1)
    .map((q, i) => Math.hypot(q.x - points[i].x, q.y - points[i].y) * pointsToMetres(1, scale ?? 0));
  const offsets = gaps.filter((g) => g > STRAIGHT_LIMIT_M);
  const extra = offsets.reduce((sum, g) => sum + g, 0);
  const note = c.note ?? (offsets.length ? offsetCount(offsets.length) + " - " + offsets.length * 2 + " coudes" : "");
  const done = marks.every((m) => m.same);
  const blocked =
    stale ||
    done ||
    gaps.some((g) => g > OFFSET_LIMIT_M) ||
    !normalizeVerticalNature(c.nature) ||
    (!!c.number && !normalizeVerticalNumber(c.number)) ||
    marks.some((m) => m.occupied) ||
    !!vertical?.buildings.some((b) => b !== c.passages[0].level.building);
  return {
    name,
    vertical,
    marks,
    gaps,
    offsets,
    extra,
    note,
    done,
    stale,
    blocked,
    /** The passages it would mark. */
    passages: c.passages.filter((_, i) => !marks[i].same),
  };
}
type Proposal = RiserEntry | ReturnType<typeof describe>;
export function DetectedPassages({ project, data, level, plan, busy, run, reload, received, children }: Props) {
  const [scope, setScope] = useState("level");
  const [items, setItems] = useState<Suggestion[]>([]);
  const [status, setStatus] = useState("");
  const [showSingles, setShowSingles] = useState(false);
  // The rubric the risers were compared with, and every riser read, whatever has been added since.
  const [compared, setCompared] = useState<{ register: StoredVerticalRegister; read: RiserChain[] } | null>(null);
  const ref = referenceOf(data, level.building);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const update = (key: number, patch: Partial<Suggestion>) =>
    setItems((all) => all.map((c) => (c.key === key ? { ...c, ...patch } : c)));
  const described = useMemo(
    () => new Map(items.filter((c) => !isRiser(c)).map((c) => [c.key, describe(c, data)])),
    [items, data],
  );
  const describedOf = (c: Suggestion) => described.get(c.key)!;
  const entries = useMemo(() => {
    const risers = items.filter(isRiser);
    const told = compared && ref ? riserEntries(risers, { ...compared, data, frame: ref }) : [];
    return new Map(told.map((entry, i) => [risers[i].key, entry]));
  }, [items, data, compared, ref]);
  const entryOf = (c: Suggestion) => entries.get(c.key)!;
  const singles = items.filter(single).length;
  const shown = showSingles ? items : items.filter((c) => !single(c));
  const proposalOf = (c: Suggestion): Proposal => (isRiser(c) ? entryOf(c) : describedOf(c));
  const nameOf = (c: Suggestion) => proposalOf(c).name;
  const eligible = shown.filter((c) => !proposalOf(c).blocked);
  const selected = eligible.filter((c) => c.checkedAgainst === data);
  const names = selected.filter((c) => c.number).map((c) => c.nature + "." + c.number);
  const repeatedName = names.find((name, index) => names.indexOf(name) !== index);
  const spotsOf = (list: Suggestion[]) => (ref ? sharedSpots(list.map(proposalOf), ref) : new Map<Proposal, Proposal>());
  const spots = spotsOf(shown);
  const [clash] = spotsOf(selected);
  /** Ticks what leaves no question: one proposal per name and per spot. */
  function checkAll() {
    const taken = new Set<string>();
    setItems(
      items.map((c) => {
        const { name, blocked } = proposalOf(c);
        const clear = isRiser(c)
          ? !c.doubt && !entryOf(c).questions.length && !taken.has(name)
          : !describedOf(c).marks.some((m) => !m.same && m.other);
        if (blocked || !clear || spots.has(proposalOf(c))) return { ...c, checkedAgainst: null };
        taken.add(name);
        return { ...c, checkedAgainst: data };
      }),
    );
  }
  async function detect() {
    setItems([]);
    setCompared(null);
    setShowSingles(false);
    const task = new AbortController();
    controller.current = task;
    const sheets = new Map<string, { cal: NonNullable<ReturnType<typeof calageOf>>; levels: Level[] }>();
    for (const l of data.levels.filter(
      (l) => l.building === level.building && (scope === "all" || l.id === level.id),
    )) {
      for (const p of l.plans) {
        const cal = calageOf(data, l, p);
        if (!cal || cal.status !== "validated" || cal.review) continue;
        const key = pageKey(p),
          entry = sheets.get(key) ?? { cal, levels: [] };
        if (!entry.levels.some((existing) => existing.id === l.id)) entry.levels.push(l);
        sheets.set(key, entry);
      }
    }
    const passages: LocatedPassage[] = [],
      notices: string[] = [];
    let completed = 0;
    try {
      for (const { cal, levels } of sheets.values()) {
        setStatus("Lecture " + ++completed + "/" + sheets.size + " - " + levels.map((l) => l.level).join(", "));
        const sheetName = levels.map((l) => l.level).join(", ") + " - page " + cal.page;
        let response: Response;
        try {
          response = await fetch("/api/affaires/" + project + "/takeoff/reperage/detect", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              building: level.building,
              page: identity(cal),
            }),
            signal: task.signal,
          });
        } catch (error) {
          if (task.signal.aborted) throw error;
          notices.push(sheetName + " - lecture impossible : repérez à la main");
          continue;
        }
        const body = await response.json().catch(() => null);
        if (!response.ok) {
          if (body?.error?.code === "REPERAGE_CONFLICT" || response.status === 401 || response.status === 403) {
            await reload();
            throw Error(body?.error?.message ?? "La rubrique a changé : relancez la détection.");
          }
          notices.push(sheetName + " - lecture impossible : repérez à la main");
          continue;
        }
        const parsed = detectionResult.safeParse(body?.data);
        if (!parsed.success) {
          notices.push(sheetName + " - lecture impossible : repérez à la main");
          continue;
        }
        const answer = parsed.data;
        if (
          answer.calage.id !== cal.id ||
          answer.calage.revision !== cal.revision ||
          answer.frame.id !== ref?.id ||
          answer.frame.revision !== ref.revision ||
          answer.stack_revision !== data.stack_revision ||
          answer.register_revision !== data.register_revision
        ) {
          await reload();
          throw Error("Le repérage a changé entre-temps. Relancez la détection.");
        }
        if (answer.status === "scan")
          notices.push(sheetName + " - plan scanné : détection impossible, repérez à la main");
        else if (answer.status === "drawn_letters")
          notices.push(sheetName + " - texte non sélectionnable : étiquettes non lues, repérez à la main");
        else if (!answer.candidates.length) notices.push(sheetName + " - aucun passage détecté");
        for (const l of levels)
          for (const candidate of answer.candidates) passages.push({ ...candidate, level: l, calage: cal });
      }
      const symbols = chainPassages(
        passages.filter((p) => p.kind !== "circle"),
        ref?.frame_denominator ?? null,
      );
      const circles = passages.filter((p) => p.kind === "circle");
      const risers = circles.length ? await countedRisers(circles, symbols) : [];
      const found = [...risers.map(({ c, entry }) => ({ ...c, given: !!c.number && !entry.vertical })), ...symbols.map((c) => ({ ...c, given: false }))];
      setItems(found.map((c, key) => ({ ...c, key, checkedAgainst: null, note: null })));
      const proposed = symbols.length + risers.filter(({ c, entry }) => !single(c) && !entry.done).length;
      const added = risers.map(({ entry }) => entry).filter((entry) => !entry.blocked);
      const doubtful = total(added.filter((entry) => entry.questions.length));
      setStatus(
        [
          sheets.size ? proposed + (proposed > 1 ? " propositions" : " proposition") : "Aucune feuille validée à détecter.",
          total(added) && frenchMetres(total(added)) + " m",
          doubtful && "dont " + frenchMetres(doubtful) + " m à vérifier",
          ...notices,
        ]
          .filter(Boolean)
          .join(" - "),
      );
    } catch (error) {
      setStatus(task.signal.aborted ? "Détection annulée." : "Détection interrompue.");
      if (!task.signal.aborted) throw error;
    } finally {
      controller.current = null;
    }
  }
  /** The risers beside the rubric as it is now, with the altitudes of its levels: the certain ones first. */
  async function countedRisers(circles: LocatedPassage[], symbols: PassageChain[]) {
    const register = unwrapTakeoffActionResult(await loadTakeoffVerticalRegisterAction(project));
    if (!ref || register.stack_revision !== data.stack_revision || register.revision !== data.register_revision) {
      await reload();
      throw Error("Le repérage a changé entre-temps. Relancez la détection.");
    }
    const rank = (c: RiserChain) => (!c.runs.length ? 2 : c.doubt ? 1 : 0);
    const chains = chainRisers(circles, register.levels, ref.frame_denominator).sort(
      (left, right) => rank(left) - rank(right) || left.nature.localeCompare(right.nature),
    );
    setCompared({ register, read: chains });
    const context = { data, register, frame: ref };
    const numbered = numberRisers(chains, context, symbols.flatMap((c) => (c.number ? c.nature + "." + c.number : [])));
    return riserEntries(numbered, { ...context, read: chains }).map((entry, i) => ({ c: numbered[i], entry }));
  }
  async function confirm(group: Suggestion[]) {
    if (!ref || !group.length) return;
    const spec = (c: Suggestion) =>
      isRiser(c)
        ? riserSpec(c)
        : { material: unique(c.passages.map((p) => p.material)), diameter: unique(c.passages.map((p) => p.diameter)) };
    const verticals = group.flatMap((c) => {
      const riser = isRiser(c) ? entryOf(c) : null;
      const { vertical, blocked } = riser ?? describedOf(c);
      if (blocked) throw Error("Vérifiez les passages sélectionnés.");
      const { marks, offsets, extra, note } = riser ? { marks: [], offsets: [], extra: 0, note: null } : describedOf(c);
      const passages = riser?.passages ?? c.passages;
      if (!passages.length) return [];
      return {
        nature: c.nature,
        number: c.number,
        vertical: vertical ? { id: vertical.id, revision: data.register_revision } : null,
        offset_count: offsets.length,
        extra_m: extra,
        extra_note: note || null,
        ...spec(c),
        marks: passages.map((p, i) => ({
          level_id: p.level.id,
          page: identity(p.calage),
          calage: stamp(p.calage),
          point: {
            x: p.point.x / p.calage.page_width_pt,
            y: p.point.y / p.calage.page_height_pt,
          },
          expect: marks[i]?.same ? stamp(marks[i].same!) : null,
        })),
      };
    });
    const heights = group.flatMap((c) => (isRiser(c) ? riserHeights(c, entryOf(c)) : []));
    const result = await confirmDetectedVerticals(
      project,
      {
        building: level.building,
        fingerprint: data.resets[level.building]?.fingerprint ?? null,
        frame: stamp(ref),
        register_revision: data.register_revision,
        stack_revision: data.stack_revision,
        verticals,
      },
      heights,
    );
    // A failure may only be an answer that was lost: what is stored tells whether the confirmation went through.
    if (
      !result.ok &&
      (result.error.code === "REPERAGE_CONFLICT" ||
        unwrapTakeoffActionResult(await loadReperage(project))?.register_revision !== data.register_revision)
    ) {
      await reload();
      throw Error("La rubrique a changé : relancez la détection.");
    }
    unwrapTakeoffActionResult(result);
    let next: Reperage | null;
    try {
      const [plan, register] = await Promise.all([
        loadReperage(project),
        compared && loadTakeoffVerticalRegisterAction(project),
      ]);
      next = unwrapTakeoffActionResult(plan);
      if (compared && register) setCompared({ ...compared, register: unwrapTakeoffActionResult(register) });
    } catch {
      setItems([]);
      throw Error("Confirmation enregistrée. Rechargez le repérage pour voir les nouveaux repères.");
    }
    received(next);
    // Keep the remaining candidates only when the new snapshot differs by our own gesture.
    const expectedNewMarks = verticals.flatMap((v) => v.marks).filter((m) => m.expect === null).length;
    const markRevisions = new Map(next?.marks.map((m) => [m.id, m.revision]));
    const calages = new Map(next?.calages.map((c) => [c.id, c]));
    const sameContext =
      next &&
      next.can_write &&
      next.stack_revision === data.stack_revision &&
      next.register_revision === data.register_revision + (heights.length ? 1 : 0) + (verticals.length ? 1 : 0) &&
      next.marks.length === data.marks.length + expectedNewMarks &&
      data.marks.every((m) => markRevisions.get(m.id) === m.revision) &&
      next.calages.length === data.calages.length &&
      data.calages.every(
        (c) =>
          calages.get(c.id)?.revision === c.revision && calages.get(c.id)?.frame_denominator === c.frame_denominator,
      );
    const left = items.filter((c) => !group.includes(c)).map((c) => ({ ...c, checkedAgainst: null }));
    // Another row may have just taken a number that was only given to this one: it takes the next, never that vertical.
    const names = next?.verticals.map((v) => v.name) ?? [], carried = (c: Suggestion) => c.nature + "." + c.number;
    giveNumbers(left.filter((c) => c.given && names.includes(carried(c))), [...names, ...left.map(carried)]);
    setItems(sameContext ? left : []);
    setStatus(
      sameContext
        ? "Confirmation enregistrée."
        : "Confirmation enregistrée. Le repérage a changé, relancez la détection.",
    );
  }
  const overlays = shown.flatMap((c) =>
    c.passages
      .filter((p) => p.level.id === level.id && pageKey(p.calage) === pageKey(plan))
      .map((p) => ({ point: p.point, name: nameOf(c) })),
  );
  const panel = data.can_write && ref && (
    <section aria-label="Détection des verticales" className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect
          aria-label="Portée de la détection"
          value={scope}
          disabled={busy}
          onChange={(e) => setScope(e.target.value)}
        >
          <option value="level">Niveau courant</option>
          <option value="all">Tous les niveaux validés</option>
        </NativeSelect>
        <Button variant="outline" disabled={busy} onClick={() => run(detect)}>
          Détecter les verticales
        </Button>
        {controller.current && (
          <Button variant="outline" onClick={() => controller.current?.abort()}>
            Annuler la détection
          </Button>
        )}
      </div>
      <p role="status">
        {status}
        {!ref.frame_denominator && " - échelle inconnue : passages présentés niveau par niveau"}
      </p>
      {singles > 0 && (
        <label className="block">
          <input type="checkbox" checked={showSingles} onChange={(e) => setShowSingles(e.target.checked)} /> À vérifier :{" "}
          {singles} {singles > 1 ? "cercles" : "cercle"} à une seule étiquette, non {singles > 1 ? "comptés" : "compté"}
        </label>
      )}
      {shown.length > 0 && (
        <>
          <Button variant="outline" disabled={busy || !eligible.length} onClick={checkAll}>
            Tout cocher
          </Button>{" "}
          <Button disabled={busy || !selected.length || !!repeatedName || !!clash} onClick={() => run(() => confirm(selected))}>
            Ajouter la sélection ({selected.length})
          </Button>
          {repeatedName && (
            <p>Plusieurs propositions portent le nom {repeatedName}. Choisissez-en une ou corrigez leurs numéros.</p>
          )}
          {clash && (
            <p>
              {clash[1].name} et {clash[0].name} sont au même endroit. Gardez-en une.
            </p>
          )}
          {shown.some(isRiser) && (
            <DetectedRisers
              rows={shown.filter(isRiser).map((c) => ({
                key: c.key,
                riser: c,
                entry: entryOf(c),
                checked: !entryOf(c).blocked && c.checkedAgainst === data,
              }))}
              spots={spots}
              busy={busy}
              onCheck={(key, checked) => update(key, { checkedAgainst: checked ? data : null })}
              onNumber={(key, number) => update(key, { number, given: false, checkedAgainst: null })}
            />
          )}
          <div className="overflow-auto" hidden={shown.every(isRiser)}>
            <table className="register-table [&_td]:whitespace-normal [&_td]:py-2 [&_td]:align-top" data-register="atelier">
              <thead>
                <tr>
                  <th>Verticale proposée</th>
                  <th>Passages et écarts</th>
                  <th>Confirmation</th>
                </tr>
              </thead>
              <tbody>
                {shown.filter((c) => !isRiser(c)).map((c) => {
                  const { name, vertical, marks, done, stale, blocked, gaps, offsets, extra, note } = describedOf(c);
                  return (
                    <tr key={c.key}>
                      <td>
                        <label>
                          <input
                            type="checkbox"
                            aria-label={"Sélectionner " + name}
                            checked={!blocked && c.checkedAgainst === data}
                            disabled={busy || blocked}
                            onChange={(e) => update(c.key, { checkedAgainst: e.target.checked ? data : null })}
                          />{" "}
                          {name} (proposé)
                        </label>
                        {spots.has(describedOf(c)) && (
                          <div>Au même endroit que {spots.get(describedOf(c))!.name} : une seule des deux.</div>
                        )}
                        <div>
                          {c.passages[0].level.level}
                          {c.passages.length > 1 && " → " + c.passages.at(-1)!.level.level}
                          {[...new Set(c.passages.map((p) => p.diameter).filter(Boolean))]
                            .map((d) => " - " + d)
                            .join("")}
                          {offsets.length > 0 && " - " + offsetCount(offsets.length)}
                        </div>
                        {c.passages.length === 1 && (
                          <div>Un seul niveau : pas de tronçon, diamètre à saisir dans la rubrique.</div>
                        )}
                        {stale && <div>Calage modifié : relancez la détection.</div>}
                        {vertical && <div>Correspond à {name} de la rubrique</div>}
                        {c.ambiguous && <div>Plusieurs voisins possibles - vérifier le numéro</div>}
                        <label>
                          Nature{" "}
                          <Input
                            size="sm"
                            aria-label={"Nature proposée " + (c.key + 1)}
                            value={c.nature}
                            maxLength={8}
                            disabled={busy}
                            onChange={(e) =>
                              update(c.key, {
                                nature: e.target.value.toUpperCase().replace(/\s+/gu, ""),
                                checkedAgainst: null,
                              })
                            }
                          />
                        </label>
                        <label>
                          Numéro{" "}
                          <Input
                            size="sm"
                            value={c.number ?? ""}
                            placeholder="Prochain numéro"
                            maxLength={6}
                            disabled={busy}
                            onChange={(e) =>
                              update(c.key, {
                                number: e.target.value.toUpperCase().replace(/\s+/gu, "") || null,
                                checkedAgainst: null,
                              })
                            }
                          />
                        </label>
                      </td>
                      <td>
                        {c.passages.map((p, i) => (
                          <div key={p.level.id}>
                            {p.level.level} - {p.kind === "ring" ? "Anneau et croisillon" : "Flèche"}
                            {p.label && " - " + p.label}
                            {p.warning && " - " + p.warning}
                            {i > 0 && " - " + Math.round(gaps[i - 1] * 100) + " cm"}
                            {marks[i].same
                              ? " - déjà repérée"
                              : marks[i].other && " - déjà repérée par " + marks[i].other}
                          </div>
                        ))}
                        {offsets.length > 0 && (
                          <label>
                            Complément proposé (
                            {extra.toLocaleString("fr-FR", {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}{" "}
                            m à vol d&apos;oiseau)
                            <Input
                              size="sm"
                              aria-label="Note du dévoiement"
                              disabled={busy}
                              maxLength={120}
                              value={note}
                              onChange={(e) => update(c.key, { note: e.target.value })}
                            />
                          </label>
                        )}
                      </td>
                      <td>
                        {done ? (
                          "Déjà repérée"
                        ) : (
                          <Button disabled={busy || blocked} onClick={() => run(() => confirm([c]))}>
                            {vertical ? "Rattacher à " + name : "Ajouter à la rubrique"}
                          </Button>
                        )}
                        {marks.some((m) => m.occupied) && <div>Un repère occupe déjà ce niveau.</div>}
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() => setItems(items.filter((row) => row.key !== c.key))}
                        >
                          Ignorer
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
  return children(overlays, panel);
}
