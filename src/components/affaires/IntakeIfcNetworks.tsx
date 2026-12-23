"use client";

import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { byDisplayName } from "@/lib/cad/name-order";
import type { IfcModel } from "@/lib/cad/ifc";
import { ifcLengthLabel } from "@/lib/cad/ifc-quantities";
import { ifcChoiceSchema, matchesIfcChoice, type IfcChoice, type IfcIdentity } from "@/lib/cad/ifc-selection";
import { stripAccents } from "@/lib/text/fold";

export type IfcDocument = { url: string; identity: IfcIdentity; canManage: boolean; reloadOriginal: () => void };

type State = { saved?: IfcChoice; draft?: boolean[]; saving?: boolean; error?: string; conflict?: boolean };
const maskOf = (kept: boolean[]) => kept.map(on => on ? "1" : "0").join("");

/** Mount once per document and content hash. Never export the full file while its saved scope is unknown. */
export function useIfcChoice(model: IfcModel, document?: IfcDocument) {
  const [state, set] = useState<State>({});
  const [attempt, retry] = useState(0);
  const url = document?.url;
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      try {
        const response = await fetch(url, { signal, cache: "no-store" });
        if (!response.ok) throw new Error();
        const saved = ifcChoiceSchema.parse((await response.json()).data);
        if (!signal.aborted) set({ saved });
      } catch {
        if (!signal.aborted) set({ error: "Impossible de vérifier les réseaux enregistrés. Relancez la lecture avant de relever les quantités." });
      }
    })();
    return () => controller.abort();
  }, [url, attempt]);

  const items = model.networks?.items;
  const selection = state.saved?.selection;
  const waiting = !!url && !state.saved;
  const outdated = !!(document && selection && !matchesIfcChoice(selection, document.identity, items?.length ?? 0));
  const baseline = useMemo(() => items?.map((_, i) => !waiting && !outdated && (!selection || selection.mask[i] === "1")),
    [items, waiting, outdated, selection]);
  const kept = state.draft ?? baseline;
  const dirty = state.draft && baseline && (outdated || maskOf(state.draft) !== maskOf(baseline));
  const allowed = document?.canManage && !waiting && !state.saving && !state.conflict;

  async function save() {
    if (!document || !state.saved || !allowed || !kept || !dirty) return;
    const body = { revision: state.saved.revision, selection: { ...document.identity, mask: maskOf(kept) } };
    set({ ...state, error: undefined, saving: true });
    try {
      const response = await fetch(document.url, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (response.status === 409) {
        set({ ...state, conflict: true, error: "La pièce ou le choix a changé. Vérifiez la dernière sélection avant d’enregistrer." });
        return;
      }
      if (!response.ok) throw new Error();
      const saved = ifcChoiceSchema.parse((await response.json()).data);
      if (!saved.selection || !matchesIfcChoice(saved.selection, document.identity, kept.length) || saved.selection.mask !== body.selection.mask)
        throw new Error();
      set({ saved });
    } catch {
      set({ ...state, error: "Le choix n’a pas pu être enregistré. Réessayez." });
    }
  }

  return {
    ...state, outdated, waiting, kept, dirty, save, canManage: document?.canManage,
    change: (draft: boolean[]) => set({ ...state, draft, error: state.conflict ? state.error : undefined }),
    reload: () => {
      // A conflict may concern the file itself. A fresh mask alone cannot validate a stale model.
      if (state.conflict && document) return document.reloadOriginal();
      set({});
      retry(n => n + 1);
    },
  };
}

type Choice = ReturnType<typeof useIfcChoice>;
const normalize = (text: string) => stripAccents(text.toLowerCase()).trim();

function tally(model: IfcModel) {
  const items = model.networks?.items ?? [];
  const totals = items.map((item, index) => ({ item, index, count: 0, runs: { count: 0, length: 0, lengths: 0, approximate: 0 } }));
  for (const row of model.rows) {
    const total = totals[row.network ?? -1];
    if (!total) continue;
    total.count += row.count;
    // The metres of a network are those of its pipes and ducts, not of a wall: the same as under « Réseaux ».
    if (/Segment$/.test(model.classes[row.cls] ?? "")) for (const field of ["count", "length", "lengths", "approximate"] as const) total.runs[field] += row[field];
  }
  return totals.sort((a, b) => Number(a.item.kind === "system") - Number(b.item.kind === "system")
    || byDisplayName(a.item.name, b.item.name));
}

export function IntakeIfcNetworks({ model, choice }: { model: IfcModel; choice: Choice }) {
  const [query, search] = useState("");
  const [limit, show] = useState(60);
  const totals = useMemo(() => tally(model), [model]);
  const { kept, waiting, saving, saved, dirty, error, outdated, conflict, change } = choice;
  if (!model.networks || !kept?.length) return null;
  const { items } = model.networks;
  const multiple = items.findIndex(item => item.kind === "multiple");
  const needle = normalize(query);
  const found = totals.filter(({ item }) => !needle || normalize([item.name, item.abbreviation, item.predefined].join(" ")).includes(needle));
  const count = totals.reduce((sum, row) => sum + (kept[row.index] ? row.count : 0), 0);
  function toggle(index: number, on: boolean) {
    if (!kept) return;
    const next = kept.slice();
    next[index] = on;
    // Do not keep ambiguous elements by accident as a named system is excluded.
    if (!on && items[index].kind === "system" && multiple !== -1) next[multiple] = false;
    change(next);
  }
  return (
    <section aria-labelledby="ifc-networks-title" className="document-ifc-networks">
      <header>
        <h3 id="ifc-networks-title">Réseaux à garder</h3>
        <strong>{count.toLocaleString("fr-FR")} sur {model.counted.toLocaleString("fr-FR")}</strong>
      </header>
      {error && <p className="document-cad-warnings" role="alert">{error}</p>}
      {waiting && !error && <p role="status">Lecture du choix enregistré…</p>}
      {(conflict || (waiting && error)) && <Button type="button" variant="outline" size="sm" onClick={choice.reload}>
        {conflict ? "Abandonner mes modifications et recharger" : "Réessayer"}
      </Button>}
      {!waiting && <>
        {outdated && <p className="document-cad-warnings" role="alert">La sélection précédente correspond à une autre version. Cochez les réseaux à garder.</p>}
        <p className="document-cad-hint">Le choix porte sur tous les niveaux et toutes les classes.</p>
        {multiple !== -1 && <p className="document-cad-hint">
          Les éléments de plusieurs réseaux sont comptés une seule fois, à part. Écarter un réseau décoche aussi cette ligne. Vous pouvez la recocher après vérification.
        </p>}
        <fieldset disabled={saving || conflict}>
          <legend className="sr-only">Sélection des réseaux</legend>
          {items.length > 1 && <>
            <Input type="search" aria-label="Chercher un réseau" placeholder="Nom ou abréviation" value={query}
              onChange={event => { search(event.target.value); show(60); }} />
            <div className="document-ifc-actions">
              <Button type="button" variant="link" size="sm" onClick={() => change(items.map(() => true))}>Tout garder</Button>
              <Button type="button" variant="link" size="sm" onClick={() => change(items.map(() => false))}>Tout écarter</Button>
            </div>
          </>}
          {!found.length && <p className="document-cad-hint">Aucun réseau ne correspond à la recherche.</p>}
          <ul className="document-cad-layers">
            {found.slice(0, limit).map(row => {
              const { item, index } = row;
              const name = [item.name, item.abbreviation !== item.name && item.abbreviation].filter(Boolean).join(" · ");
              const source = [item.source, item.group && `#${item.group}`, item.predefined].filter(Boolean).join(" · ");
              return <li key={index}>
                <label>
                  <input type="checkbox" checked={kept[index]} onChange={event => toggle(index, event.target.checked)} />
                  <span>{name}<small>{source}</small></span>
                  <span>{row.count.toLocaleString("fr-FR")} élément{row.count > 1 ? "s" : ""}{row.runs.count > 0 && <small>{ifcLengthLabel(row.runs) || "Longueur inconnue"}</small>}</span>
                </label>
              </li>;
            })}
          </ul>
          {found.length > limit && <Button type="button" variant="link" size="sm" onClick={() => show(limit + 60)}>Voir plus de réseaux</Button>}
        </fieldset>
        {choice.canManage && !conflict && <div className="document-ifc-actions">
          <Button type="button" variant="outline" size="sm" disabled={!dirty || saving} onClick={() => void choice.save()}>
            {saving ? "Enregistrement…" : "Enregistrer les réseaux"}
          </Button>
          <span role="status">{dirty ? "Choix non enregistré" : !outdated && saved?.selection ? "Choix enregistré" : ""}</span>
        </div>}
        {!choice.canManage && <p className="document-cad-hint">La sélection reste temporaire en lecture seule.</p>}
      </>}
    </section>
  );
}
