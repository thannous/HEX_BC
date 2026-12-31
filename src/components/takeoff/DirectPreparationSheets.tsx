"use client";

import { ArrowRight, ChevronRight } from "lucide-react";
import { useEffect, useId, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { getTakeoffObjectives, TAKEOFF_SPECIFIC_OBJECTIVES, type TakeoffPreparation, type TakeoffObjective } from "@/lib/takeoff/preparation";
import type { PreparationItemList } from "@/lib/takeoff/preparation-item-list-server";
import { preparationMethod } from "@/lib/takeoff/preparation-method";
import { plural } from "@/lib/text/plural";
import { foldText } from "@/lib/text/fold";
import { fetchItemListSnapshot, type ItemListSnapshotItem } from "./AddManualPosteDialog";
import { preparationObjective } from "./preparation-objective";
import styles from "./DirectPreparation.module.css";

export function DirectItemList({ projectId, state, manage }: {
  projectId: string; state?: PreparationItemList | null; manage: () => void;
}) {
  const [items, setItems] = useState<ItemListSnapshotItem[] | null>();
  const [query, search] = useState("");
  const revision = state?.current?.revision;
  useEffect(() => {
    if (!revision) return;
    const controller = new AbortController();
    void fetchItemListSnapshot(projectId, controller.signal).then(result => {
      if (!controller.signal.aborted) setItems(result.current?.revision === revision ? result.current.items : null);
    }, () => { if (!controller.signal.aborted) setItems(null); });
    return () => controller.abort();
  }, [projectId, revision]);
  const filtered = items?.filter(item => foldText(`${item.label} ${item.qualifiers?.network ?? ""}`).includes(foldText(query.trim())));
  return <>
    <SheetHeader>
      <SheetTitle className={styles.heading}>Postes de l’affaire</SheetTitle>
      <SheetDescription>La même liste sert à tous les plans. Choisissez les postes à mesurer dans l’atelier.</SheetDescription>
    </SheetHeader>
    <div className={styles.contents}>
      {state?.current && <h4 className="font-semibold">{state.current.origin} · {plural(state.current.itemCount, "poste", "postes")}</h4>}
      {!revision ? <p>Enregistrez une liste pour commencer à mesurer à la main.</p>
        : !filtered ? <p role="status">{items === null ? "La liste a changé ou n’est plus disponible. Rouvrez la liste." : "Lecture des postes…"}</p>
        : <>
          <Input type="search" value={query} onChange={event => search(event.target.value)} aria-label="Rechercher un poste" placeholder="Poste ou réseau…" />
          {filtered.length ? <ul className="divide-y divide-border">
            {filtered.map(item => <li className="flex items-center justify-between gap-2 py-2" key={item.id}>
              <span>{item.label}<small className="block text-muted-foreground">{item.qualifiers?.network}</small></span>
              <span className="typo-data">{item.expectedUnit}</span>
            </li>)}
          </ul> : <p>Aucun poste trouvé.</p>}
        </>}
    </div>
    <div className={styles.actions}>
      {state && <Button type="button" variant="outline" onClick={manage}>Sources et gabarits</Button>}
      <Link href={`/dashboard/affaires/${projectId}/takeoff?postes=liste#postes-a-mesurer`}
        className="inline-flex min-h-11 items-center gap-2 font-semibold text-primary underline">
        {revision ? "Gérer la liste" : "Préparer la liste"} <ArrowRight size={16} aria-hidden />
      </Link>
    </div>
  </>;
}

const operations = [
  ["count", "Comptages", "Vannes, compteurs"], ["measure_length", "Longueurs", "Conduites, câbles"],
  ["measure_area", "Surfaces", "Parois, sols"], ["extract_quantities", "Quantités écrites", "Valeurs annotées"],
] as const;
const modes = [["measure_all", "Tout mesurer"], ["pick", "Sélection"], ["estimate", "Estimation"]] as const;

export function DirectReading({ draft, itemList, scope, close, apply, disabled }: {
  draft: TakeoffPreparation; itemList?: PreparationItemList | null; scope: string; close: () => void;
  apply: (next: TakeoffPreparation, advanced: boolean) => void; disabled: boolean;
}) {
  const id = useId();
  const method = preparationMethod(itemList, draft.measurement_method);
  const [automatic, setAutomatic] = useState(method.automatic);
  const [objective, choose] = useState<TakeoffObjective>(draft.objective);
  const selected = getTakeoffObjectives(objective);
  const mode = objective === "measure_all" || objective === "estimate" ? objective : "pick";
  const list = itemList?.current;
  const missing = mode === "pick" && !selected.length;
  function proceed(advanced: boolean) {
    // Until the member continues, the sheet edits nothing. Keep any unrelated
    // conventions, secondary uses and the latest draft when the sheet closes.
    const next = draft.objective === objective ? draft : preparationObjective(draft, objective);
    apply(method.offered && itemList && method.automatic !== automatic ? { ...next,
      measurement_method: { kind: automatic ? "automatic" : "item_list", list_revision: itemList.revision },
      conventions: { ...next.conventions, confirmed: false },
    } : next, advanced);
  }

  return <>
    <SheetHeader>
      <SheetTitle className={styles.heading}>Préparer une lecture IA</SheetTitle>
      <SheetDescription className="wrap-anywhere">{scope}</SheetDescription>
    </SheetHeader>
    <div className={styles.contents}>
      <p className="border-l-2 border-success pl-4">Ces réglages guident uniquement l’IA. Vous gardez vos outils et vos pointages dans l’atelier.</p>
      {itemList && <fieldset className={styles.options} disabled={disabled}>
        <legend>Quels ouvrages rechercher ?</legend>
        <label><input type="radio" name={id} checked={!automatic} onChange={() => setAutomatic(false)} />
          <span>{list ? `Suivre les ${plural(list.itemCount, "poste", "postes")} de l’affaire` : "Suivre une liste de postes"}
            <small>{list?.origin ?? "Choisissez une liste avant le lancement."}</small></span>
        </label>
        {method.offered && <label><input type="radio" name={id} checked={automatic} onChange={() => setAutomatic(true)} />
          <span>Détection libre<small>L’IA cherche les ouvrages du plan, y compris ceux absents de la liste.</small></span>
        </label>}
      </fieldset>}
      <fieldset className={styles.options} disabled={disabled}>
        <legend>Quelles mesures relever ?</legend>
        <div className={styles.modes}>
          {modes.map(([key, title]) => <Button variant="ghost" key={key} type="button" aria-pressed={mode === key}
            onClick={() => { if (mode !== key) choose(key === "pick" ? null : key); }}>{title}</Button>)}
        </div>
        <p className="text-sm text-muted-foreground">{mode === "pick"
          ? "L’IA recherchera uniquement les mesures cochées."
          : mode === "estimate" ? "L’IA proposera des quantités indicatives avec des hypothèses à valider."
          : "L’IA recherchera toutes les mesures disponibles dans le périmètre choisi."}</p>
        {mode === "pick" && <div className={styles.measures}>
          {operations.map(([key, title, note]) => <label key={key}>
            <input type="checkbox" checked={selected.includes(key)} onChange={event => {
              const values = TAKEOFF_SPECIFIC_OBJECTIVES.filter(value => value === key ? event.target.checked : selected.includes(value));
              choose(values.length > 1 ? values : values[0] ?? null);
            }} />
            <span>{title}<small>{note}</small></span>
          </label>)}
        </div>}
      </fieldset>
      <Button type="button" className="w-full justify-between" variant="outline" disabled={disabled}
        onClick={() => proceed(true)}>Réglages avancés <ChevronRight aria-hidden /></Button>
    </div>
    <div className={styles.actions}>
      <p>{missing ? "Cochez au moins une mesure pour continuer." : "Aucune lecture ne démarre à cette étape."}</p>
      <Button type="button" variant="outline" onClick={close}>Annuler</Button>
      <Button type="button" disabled={disabled || missing} className={`${styles.primary} grow`} onClick={() => proceed(false)}>
        Vérifier la demande <ArrowRight aria-hidden />
      </Button>
    </div>
  </>;
}
