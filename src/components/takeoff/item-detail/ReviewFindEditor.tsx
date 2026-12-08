"use client";

import { Plus, Split } from "lucide-react";
import { useRef } from "react";

import { Button } from "@/components/ui/button";
import { Chip, ChipRow, ChoiceChips } from "@/components/ui/chips";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { FOUND_COMPANIONS } from "@/lib/takeoff/found-articles";
import { designationKey, type FindsView, type UnlistedFind } from "@/lib/takeoff/unlisted-finds";
import { basesWithout, entriesOf, keepOne, OTHER_UNIT, QUICK_UNITS, withCompanion, withOtherPoste, withoutPoste,
  type FindDraft, type PosteDraft } from "./reviewFindsModel";
import { SaveFindsTemplate } from "./SaveFindsTemplate";

const UNIT_CHIPS = [...QUICK_UNITS.map((unit) => ({ value: unit, label: unit })), { value: OTHER_UNIT, label: "Autre" }];
const DEFAULT_SECTION = "Postes ajoutés";
const unitChoice = ({ unit, other }: PosteDraft) => other ? OTHER_UNIT : (QUICK_UNITS as readonly string[]).includes(unit) ? unit : null;

/**
 * The postes one find becomes, edited in place under it: one card per poste (designation, unit in a tap), the split the
 * reading suggested and why, companions to add by kind, the section they go in, and the personal template made of them.
 * `room`: how many more postes the add may carry (ITEM_REVIEW_LIMITS.items for the whole command).
 */
export function ReviewFindEditor({ find, draft, sections, locked, room, viewerKey, onChange, onSavingTemplate }: {
  find: UnlistedFind;
  draft: FindDraft;
  sections: FindsView["sections"];
  locked: boolean;
  room: number;
  viewerKey: string;
  onChange: (draft: FindDraft) => void;
  onSavingTemplate: (saving: boolean) => void;
}) {
  const toFocus = useRef<string | null>(null);
  const several = draft.postes.length > 1;
  const update = (id: string, change: Partial<PosteDraft>) =>
    onChange({ ...draft, postes: draft.postes.map((entry) => entry.id === id ? { ...entry, ...change } : entry) });
  const added = ({ draft: next, added: id }: { draft: FindDraft; added: string | null }) => {
    toFocus.current = id;
    onChange(next);
  };
  return (
    <fieldset disabled={locked} className="flex min-w-0 flex-col gap-4">
      <legend className="sr-only">Postes à créer</legend>
      {draft.why ? (
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
          {draft.why}.{" "}
          <Button type="button" variant="link" size="sm" className="pointer-coarse:min-h-11" onClick={() => onChange(keepOne(find, draft))}>
            Garder un seul poste
          </Button>
        </p>
      ) : null}
      {draft.postes.map((entry, offset) => {
        const kind = FOUND_COMPANIONS.find(({ key }) => key === entry.companion);
        return (
          <div key={entry.id} role="group" aria-label={`Poste ${offset + 1}`}
            className="flex min-w-0 flex-col gap-2 rounded-control border border-border-subtle bg-surface px-2 py-4">
            {several ? (
              <div className="flex min-w-0 items-center justify-between gap-2">
                <span className="typo-meta">Poste {offset + 1}{kind ? ` · ${kind.chip}` : ""}</span>
                <Button type="button" variant="ghost" size="xs" className="pointer-coarse:h-11" onClick={() => {
                  toFocus.current = (draft.postes[offset + 1] ?? draft.postes[offset - 1]).id;
                  onChange(withoutPoste(draft, entry.id));
                }}>Retirer</Button>
              </div>
            ) : null}
            <label className="flex min-w-0 flex-col gap-1 text-sm">
              <span>Désignation</span>
              {/* Read whole in a narrow window: the designation wraps over a few lines, one line of text all the same. */}
              <Textarea value={entry.label} required maxLength={4000} rows={2}
                className="max-h-20 min-h-14 resize-none px-2 py-2 text-sm"
                ref={(input) => {
                  if (input && toFocus.current === entry.id) {
                    toFocus.current = null;
                    input.focus();
                  }
                }}
                onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
                onChange={(event) => update(entry.id, { label: event.target.value.replace(/[\r\n]+/gu, " ") })} />
            </label>
            <div className="flex min-w-0 flex-col gap-1 text-sm">
              <span aria-hidden="true">Unité</span>
              <ChoiceChips label="Unité" size="compact" options={UNIT_CHIPS} value={unitChoice(entry)} disabled={locked}
                onValueChange={(value) => update(entry.id, value === OTHER_UNIT
                  ? { other: true, unit: (QUICK_UNITS as readonly string[]).includes(entry.unit) ? "" : entry.unit }
                  : { other: false, unit: value })} />
            </div>
            {entry.other ? (
              <label className="flex min-w-0 flex-col gap-1 text-sm">
                <span>Autre unité</span>
                <Input value={entry.unit} required maxLength={32} placeholder="ml, kg, h…"
                  onChange={(event) => update(entry.id, { unit: event.target.value })} />
              </label>
            ) : null}
          </div>
        );
      })}
      {!several && !draft.splitting ? (
        <Button type="button" variant="outline" size="sm" className="w-fit pointer-coarse:h-11" leftIcon={<Split aria-hidden="true" />}
          disabled={room < 1} onClick={() => onChange({ ...draft, splitting: true })}>Scinder en plusieurs postes</Button>
      ) : (
        <div className="flex min-w-0 flex-col gap-2">
          <span className="text-sm" aria-hidden="true">Ajouter un poste associé</span>
          <ChipRow label="Ajouter un poste associé">
            {FOUND_COMPANIONS.map((kind) => {
              const missing = basesWithout(draft, kind.key).length;
              return <Chip key={kind.key} disabled={!missing || missing > room} onClick={() => added(withCompanion(draft, kind.key))}>
                {kind.chip}
              </Chip>;
            })}
            <Chip disabled={room < 1} onClick={() => added(withOtherPoste(draft))}><Plus aria-hidden="true" className="size-4" />Autre poste</Chip>
          </ChipRow>
        </div>
      )}
      <label className="flex min-w-0 flex-col gap-1 text-sm">
        <span>{several ? `Section des ${draft.postes.length} postes` : "Section"}</span>
        <NativeSelect value={draft.section} onChange={(event) => onChange({ ...draft, section: event.target.value })}>
          <option value="default">{DEFAULT_SECTION}</option>
          {/* The default section once, whether the list already has it or not. */}
          {sections.filter((section) => designationKey(section.name) !== designationKey(DEFAULT_SECTION)).map((section) => <option key={section.itemId} value={section.itemId}>{section.name}</option>)}
          <option value="new">Nouvelle section…</option>
        </NativeSelect>
      </label>
      {draft.section === "new" ? (
        <label className="flex min-w-0 flex-col gap-1 text-sm">
          <span>Nom de la nouvelle section</span>
          <Input value={draft.sectionTitle} required maxLength={120}
            onChange={(event) => onChange({ ...draft, sectionTitle: event.target.value })} />
        </label>
      ) : null}
      <SaveFindsTemplate viewerKey={viewerKey} disabled={locked} onSavingChange={onSavingTemplate}
        lines={entriesOf(find, draft).map(({ label, unit, qualifiers }) => ({ label, unit, ...(qualifiers ? { qualifiers } : {}) }))} />
    </fieldset>
  );
}
