"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import type { LocationLinkView, ModelLevel, PosteMatchView } from "@/lib/takeoff/model-check/model-comparison";
import type { ModelKey } from "@/lib/takeoff/model-check/model-identity";

import { formatModelQuantity, verdictText } from "./model-check-format";

const AUTO = "__auto";
const NONE = "__none";

type Links = Readonly<Record<string, string | null>>;

type Props = {
  keys: readonly ModelKey[];
  levels: readonly ModelLevel[];
  locations: readonly LocationLinkView[];
  postes: readonly PosteMatchView[];
  levelLinks: Links;
  posteLinks: Links;
  onLevelLink: (locationKey: string, choice: string | null | undefined) => void;
  onPosteLink: (itemId: string, choice: string | null | undefined) => void;
};

/** A choice of the select: undefined goes back to the automatic link, null links nothing. */
const choiceOf = (value: string) => value === AUTO ? undefined : value === NONE ? null : value;
const valueOf = (links: Links, key: string) => !Object.hasOwn(links, key) ? AUTO : links[key] ?? NONE;

/**
 * The links the comparison made, level by level and poste by poste, each one the estimator can change for the session: a
 * level of the model for a location of the takeoff, a network and diameter of the model for a poste. An ambiguous poste
 * stays « non rapproché » until the estimator names its line.
 */
export function ModelCheckLinks({ keys, levels, locations, postes, levelLinks, posteLinks, onLevelLink, onPosteLink }: Props) {
  const [showUnread, setShowUnread] = useState(false);
  const levelLabel = new Map(levels.map((level) => [level.key, level.label]));
  const keyLabel = new Map(keys.map((key) => [key.key, key.label]));
  const unread = postes.filter((poste) => poste.verdict.status === "unread" && !poste.corrected);
  const shown = showUnread ? postes : postes.filter((poste) => !unread.includes(poste));
  return (
    <div className="space-y-6">
      <section aria-labelledby="model-check-levels-title" className="space-y-2">
        <h4 id="model-check-levels-title" className="text-sm font-semibold">Niveaux</h4>
        {locations.length === 0 ? (
          <p className="text-sm text-muted-foreground">Aucun plan localisé ne porte de quantité retenue : les quantités sont comparées
            sous « Non localisé », ou tous niveaux confondus.</p>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2">
            {locations.map(({ location, auto }) => (
              <li key={location.key} className="flex items-center gap-2">
                <span className="w-32 shrink-0 truncate text-sm font-medium" title={location.label}>{location.label}</span>
                <NativeSelect size="sm" aria-label={`Niveau de la maquette pour ${location.label}`}
                  value={valueOf(levelLinks, location.key)}
                  onChange={(event) => onLevelLink(location.key, choiceOf(event.target.value))}>
                  <option value={AUTO}>Automatique : {auto ? levelLabel.get(auto) : "aucun niveau"}</option>
                  {levels.map((level) => <option key={level.key} value={level.key}>{level.label}</option>)}
                  <option value={NONE}>Aucun niveau de la maquette</option>
                </NativeSelect>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="model-check-postes-title" className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 id="model-check-postes-title" className="text-sm font-semibold">Postes</h4>
          {unread.length > 0 && (
            <Button variant="link" size="sm" onClick={() => setShowUnread((value) => !value)}>
              {showUnread ? "Masquer" : "Afficher"} les postes hors comparaison ({unread.length})
            </Button>
          )}
        </div>
        <div className="overflow-x-auto rounded-control border border-border" role="region" tabIndex={0}
          aria-labelledby="model-check-postes-title">
          <table className="sheet-table w-full min-w-[760px] text-left text-sm">
            <thead className="bg-surface-subtle text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-cell-x py-cell-y">Poste</th>
                <th scope="col" className="px-cell-x py-cell-y text-right">Retenu</th>
                <th scope="col" className="px-cell-x py-cell-y">Lecture de la désignation</th>
                <th scope="col" className="px-cell-x py-cell-y">Comparé à</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {shown.map((poste) => (
                <tr key={poste.itemId}>
                  <td className="px-cell-x py-cell-y font-medium">{poste.label}</td>
                  <td className="px-cell-x py-cell-y text-right tabular-nums">{formatModelQuantity(poste.total, poste.unit)}</td>
                  <td className="px-cell-x py-cell-y text-xs text-muted-foreground">{verdictText(poste.verdict, poste.excluded)}</td>
                  <td className="px-cell-x py-cell-y">
                    <NativeSelect size="sm" aria-label={`Ligne de la maquette pour ${poste.label}`}
                      value={valueOf(posteLinks, poste.itemId)}
                      onChange={(event) => onPosteLink(poste.itemId, choiceOf(event.target.value))}>
                      <option value={AUTO}>Automatique : {poste.auto ? keyLabel.get(poste.auto) ?? "réseau exclu" : "non rapproché"}</option>
                      {keys.map((key) => <option key={key.key} value={key.key}>{key.label}</option>)}
                      <option value={NONE}>Non rapproché</option>
                    </NativeSelect>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
