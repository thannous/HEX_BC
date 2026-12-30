"use client";

import { memo, useState } from "react";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { OneLine } from "@/components/ui/one-line";
import { RegisterTableScroll } from "@/components/ui/register-card";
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
export const ModelCheckLinks = memo(function ModelCheckLinks({ keys, levels, locations, postes, levelLinks, posteLinks, onLevelLink, onPosteLink }: Props) {
  const [showUnread, setShowUnread] = useState(false);
  // One poste's list of model lines at a time: every key in every poste's list would be postes × keys options at once.
  const [editing, setEditing] = useState<string | null>(null);
  const levelLabel = new Map(levels.map((level) => [level.key, level.label]));
  const keyLabel = new Map(keys.map((key) => [key.key, key.label]));
  const unread = (poste: PosteMatchView) => poste.verdict.status === "unread" && !poste.corrected;
  const unreadCount = postes.filter(unread).length;
  const shown = showUnread ? postes : postes.filter((poste) => !unread(poste));
  const autoText = (poste: PosteMatchView) => `Automatique : ${poste.auto ? keyLabel.get(poste.auto) ?? "réseau exclu" : "non rapproché"}`;
  const choiceText = (poste: PosteMatchView) => {
    const value = valueOf(posteLinks, poste.itemId);
    return value === AUTO ? autoText(poste) : value === NONE ? "Non rapproché" : keyLabel.get(value) ?? "Non rapproché";
  };
  return (
    <div className="space-y-4">
      <section aria-labelledby="model-check-levels-title" className="space-y-2">
        <h4 id="model-check-levels-title" className="text-sm font-semibold">Niveaux</h4>
        {locations.length === 0 ? (
          <p className="text-sm text-muted-foreground">Aucune quantité retenue n&apos;a de niveau : comparaison sous « Non localisé » ou tous niveaux confondus.</p>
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
          {unreadCount > 0 && (
            <Button variant="link" size="sm" onClick={() => setShowUnread((value) => !value)}>
              {showUnread ? "Masquer" : "Afficher"} les postes hors comparaison ({unreadCount})
            </Button>
          )}
        </div>
        <RegisterTableScroll label="Postes">
          <table className="register-table" data-register="atelier">
            <thead>
              <tr>
                <th scope="col">Poste</th>
                <th scope="col" data-figure>Retenu</th>
                <th scope="col">Lecture de la désignation</th>
                <th scope="col">Comparé à</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((poste) => (
                <tr key={poste.itemId}>
                  <td className="w-full max-w-0 min-w-64 font-medium"><OneLine>{poste.label}</OneLine></td>
                  <td data-figure>{formatModelQuantity(poste.total, poste.unit)}</td>
                  <td className="text-muted-foreground">{verdictText(poste.verdict, poste.excluded)}</td>
                  <td>
                    {editing === poste.itemId ? (
                      <NativeSelect size="sm" aria-label={`Ligne de la maquette pour ${poste.label}`} autoFocus
                        value={valueOf(posteLinks, poste.itemId)} onBlur={() => setEditing(null)}
                        onChange={(event) => {
                          onPosteLink(poste.itemId, choiceOf(event.target.value));
                          setEditing(null);
                        }}>
                        <option value={AUTO}>{autoText(poste)}</option>
                        {keys.map((key) => <option key={key.key} value={key.key}>{key.label}</option>)}
                        <option value={NONE}>Non rapproché</option>
                      </NativeSelect>
                    ) : (
                      <Button variant="outline" size="sm" aria-label={`Ligne de la maquette pour ${poste.label} : ${choiceText(poste)}. Changer`}
                        onClick={() => setEditing(poste.itemId)}>
                        {choiceText(poste)}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </RegisterTableScroll>
      </section>
    </div>
  );
});
