"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { sendVersionOf } from "@/components/takeoff/send-dialog/send-destination";
import { Alert } from "@/components/ui/alert";
import { NativeSelect } from "@/components/ui/native-select";
import { StateSign, type StateSignKind } from "@/components/ui/state-sign";
import { TaskOutcome, TaskSection } from "@/components/ui/task-dialog";
import type { ItemSendPreviewResponse } from "@/lib/takeoff/item-send-contracts";
import { ITEM_SEND_BREAKDOWN_LABELS, ITEM_SEND_BREAKDOWNS, type ItemSendBreakdown } from "@/lib/takeoff/item-send-plan";
import { plural } from "@/lib/text/plural";
import { QUANTITY_FORMAT as quantity } from "@/lib/format/fr";

// Lot 4, PR 5c: what the preview of the send of one plan by item shows, read only: the outcome first (how many postes
// leave, stay or wait for a choice, into which estimate, with which breakdown), then the lines the confirmation creates or
// feeds with their quantity before and after and what makes it (what other analyses already brought, what an earlier send
// of this same plan brought and this one replaces, what this plan adds), then what does not leave, grouped by reason, and
// the mapping rules' effects.

type Preview = ItemSendPreviewResponse;
type Destination = NonNullable<Preview["destination"]>;

const sourceLabels = { verified_count: "Comptage vérifié", measured: "Mesure retenue", entered: "Saisie du plan" } as const;
export const formatItemSendQuantity = (value: number | null, unit?: string | null) =>
  value === null ? "" : `${quantity.format(value)}${unit ? ` ${unit}` : ""}`;

const destinationKey = (destination: Destination | null) => (!destination ? ""
  : destination.kind === "first_draft" ? "first" : `draft:${destination.version_id}`);

const UNALLOCATED_REASONS: Record<NonNullable<Preview["lines"][number]["compartment"]["reason"]>, string> = {
  location_unknown: "localisation inconnue",
  location_multiple: "plusieurs localisations",
  location_to_confirm: "localisation à confirmer",
};

const TARGET_LABELS: Record<Preview["lines"][number]["target"], string> = {
  dpgf_line: "ligne du DPGF", earlier_line: "ligne d’un envoi précédent", new_line: "nouvelle ligne",
};

/** The postes of the preview by their fate: those that leave, those that wait for a choice, those that stay. */
export function itemSendCounts(data: Preview) {
  const leaving = new Set(data.lines.map((line) => line.item_id));
  const staying = new Set(data.not_sent.map((entry) => entry.item_id).filter((id) => !leaving.has(id)));
  const pending = new Set(data.to_resolve.map((point) => point.item_id)
    .filter((id): id is string => id !== null && !leaving.has(id) && !staying.has(id)));
  return { leaving: leaving.size, staying: staying.size, pending: pending.size };
}

/**
 * The outcome, read first: the postes that leave, wait or stay, and the estimate that receives them, with the choice of
 * draft and of breakdown that change it.
 */
export function ItemSendOutcome({ data, disabled, breakdownDisabled, onDestinationChange, onBreakdownChange }: {
  data: Preview; disabled: boolean; breakdownDisabled: boolean;
  onDestinationChange: (destination: Destination) => void; onBreakdownChange: (breakdown: ItemSendBreakdown) => void;
}) {
  const counts = itemSendCounts(data);
  const version = data.destination?.kind === "existing_draft" ? sendVersionOf(data.destination_label) : null;
  const firstDraft = data.destination?.kind === "first_draft";
  const rest = [counts.pending > 0 ? `${counts.pending} à trancher` : null,
    plural(counts.staying, "poste reste", "postes restent")].filter(Boolean).join(" · ");
  return (
    <TaskOutcome label="Résultat de l’envoi"
      figure={{ label: "Postes de ce plan", value: String(counts.leaving),
        unit: counts.leaving > 1 ? "postes partent" : "poste part", note: rest }}
      barLabel="Postes de ce plan"
      segments={[{ value: counts.leaving, tone: "ink", label: "Partent" }, { value: counts.pending, tone: "warning", label: "À trancher" },
        { value: counts.staying, tone: "soft", label: "Restent" }]}
      details={data.destination ? [
        { term: "Devis", value: firstDraft ? "Nouveau devis" : version?.name ?? data.destination_label ?? "Brouillon choisi", mono: false },
        { term: "Statut", value: firstDraft ? "Créé à la confirmation" : version?.status ?? "Brouillon", mono: false },
      ] : undefined}>
      {data.destinations.length > 1 ? <ItemSendDestinationChoice data={data} disabled={disabled} onChange={onDestinationChange} /> : null}
      {data.destination ? (
        <p className="m-0 text-xs text-muted-foreground" data-testid="item-send-destination">
          {firstDraft ? "La confirmation crée un brouillon avec le moteur de calcul 3 et y écrit les postes de ce plan."
            : `Les postes de ce plan alimentent ${data.destination_label ?? "le brouillon choisi"} : seules leurs quantités changent, jamais un prix.`}
        </p>
      ) : null}
      <ItemSendBreakdownChoice value={data.breakdown} disabled={breakdownDisabled} onChange={onBreakdownChange} />
    </TaskOutcome>
  );
}

/** The choice among the affaire's drafts (an issued version stays intact, so it cannot be chosen). */
function ItemSendDestinationChoice({ data, disabled, onChange }: {
  data: Preview; disabled: boolean; onChange: (destination: Destination) => void;
}) {
  const choosable = data.destinations.filter((option) => option.destination !== null);
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor="item-send-destination-choice" className="text-xs font-semibold text-foreground-secondary">
        Devis qui reçoit les postes de ce plan
      </label>
      <NativeSelect id="item-send-destination-choice" size="sm" className="w-full" disabled={disabled}
        value={destinationKey(data.destination)}
        onChange={(event) => {
          const chosen = choosable.find((option) => destinationKey(option.destination) === event.target.value);
          if (chosen?.destination) onChange(chosen.destination);
        }}>
        <option value="" disabled>Choisir le devis</option>
        {data.destinations.map((option, index) => (
          <option key={option.destination ? destinationKey(option.destination) : `blocked-${index}`}
            value={option.destination ? destinationKey(option.destination) : `blocked-${index}`} disabled={option.destination === null}>
            {option.label}{option.blocked === "issued_only" ? " (émise, reste intacte)" : ""}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}

/** « Ensemble » by default, « Par niveau », « Par bâtiment »: each choice computes the preview again. */
export function ItemSendBreakdownChoice({ value, disabled, onChange }: {
  value: ItemSendBreakdown; disabled: boolean; onChange: (breakdown: ItemSendBreakdown) => void;
}) {
  return (
    // Laid out as a row of the definition list above it: the term at the start (a floated legend still names the group),
    // the choices at the end, beside it while they fit.
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <legend className="float-left me-4 flex h-8 items-center p-0 text-sm text-muted-foreground">Découpage</legend>
      <div className="flex flex-wrap justify-end gap-x-4">
        {ITEM_SEND_BREAKDOWNS.map((breakdown) => (
          <label key={breakdown} className="flex min-h-8 items-center gap-2 text-sm">
            <input type="radio" name="item-send-breakdown" value={breakdown} checked={value === breakdown} disabled={disabled}
              onChange={() => onChange(breakdown)} />
            {ITEM_SEND_BREAKDOWN_LABELS[breakdown]}
          </label>
        ))}
      </div>
      <p className="clear-left m-0 mt-1 text-xs text-muted-foreground">
        Une ligne par localisation confirmée, sinon « Non réparti ».
      </p>
    </fieldset>
  );
}

/** The sections the confirmation creates, by the list's lot and family, each by its identity. */
export function ItemSendSectionsCreated({ sections }: { sections: Preview["sections"] }) {
  if (sections.length === 0) return null;
  return (
    <TaskSection id="item-send-sections" title="Sections créées" count={sections.length}>
      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
        {sections.map((section) => (
          <li key={section.key} style={{ paddingInlineStart: `${(section.depth - 1) * 1}rem` }}>
            {section.title}
            {section.homonym_in_draft ? (
              <span className="text-muted-foreground"> · une section du même titre, créée à la main, existe déjà : elle n’est pas reprise</span>
            ) : null}
          </li>
        ))}
      </ul>
    </TaskSection>
  );
}

/** The quantity a line holds after the send, and how: before → after, then what makes it, one fact per part. */
function LineQuantity({ line }: { line: Preview["lines"][number] }) {
  const unit = line.unit;
  const parts = [
    line.vertical_sent ? `liaisons verticales déjà au devis ${formatItemSendQuantity(line.vertical_sent, unit)}` : null,
    line.earlier ? `déjà au devis ${formatItemSendQuantity(line.earlier, unit)}` : null,
    line.replaced_verified_total ? null : line.replaced ? `remplacé ${formatItemSendQuantity(line.replaced, unit)}` : null,
    `apport ${formatItemSendQuantity(line.added, unit)}`,
    line.quantity_source ? sourceLabels[line.quantity_source] : null,
    line.kept_entry ? "saisie conservée" : null,
    line.rounded_from !== null ? `arrondi de ${formatItemSendQuantity(line.rounded_from)}` : null,
  ].filter((part): part is string => part !== null);
  const counted = line.replaced_verified_total;
  return (
    <>
      <span className="block text-foreground">
        {line.quantity_before !== null && line.change === "fed"
          ? `${formatItemSendQuantity(line.quantity_before, unit)} → ${formatItemSendQuantity(line.quantity_after, unit)}`
          : formatItemSendQuantity(line.quantity_after, unit)}
      </span>
      <span className="block whitespace-normal font-sans text-xs text-muted-foreground">{parts.join(" · ")}</span>
      {counted ? (
        <span className="block whitespace-normal font-sans text-xs text-muted-foreground">
          Remplace {formatItemSendQuantity(counted.quantity, counted.unit)}, comptage vérifié de {counted.reading_revision == null
            ? `l’analyse ${counted.job_id}` : `la lecture n° ${counted.reading_revision}`} · p. {counted.pages.join(", ")}
          {counted.corrected_proof ? " · Remplace cet apport dont les repères ont été corrigés depuis sans confirmation." : null}
        </span>
      ) : null}
      {line.reference !== null ? (
        <span className={line.gap?.requires_review ? "block font-sans text-xs font-medium text-warning" : "block font-sans text-xs text-muted-foreground"}>
          DPGF {formatItemSendQuantity(line.reference, unit)}
          {line.gap?.percent !== null && line.gap?.percent !== undefined ? ` · écart ${quantity.format(line.gap.percent)} %` : ""}
        </span>
      ) : null}
    </>
  );
}

/** « Ce qui part »: each line the confirmation creates or feeds, its poste, where it goes and its quantity. */
export function ItemSendLines({ lines }: { lines: Preview["lines"] }) {
  if (lines.length === 0) return null;
  return (
    <TaskSection id="item-send-lines" title="Ce qui part" count={plural(lines.length, "ligne", "lignes")}>
      <div className="-mx-6 overflow-x-auto" role="region" aria-label="Lignes du devis après l’envoi, défilement" tabIndex={0}>
        <table className="register-table" data-register="synthese" aria-label="Lignes du devis après l’envoi">
          <thead>
            <tr>
              <th scope="col">Poste</th>
              <th scope="col">Destination</th>
              <th scope="col" data-figure="">Quantité</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <tr key={line.key} data-testid={`item-send-line-${line.item_id}-${line.compartment.key}`}>
                <th scope="row" className="py-2 align-top font-sans text-sm font-medium normal-case tracking-normal text-foreground">
                  <span className="block whitespace-normal">{line.label}</span>
                  <span className="block whitespace-normal font-normal text-muted-foreground">
                    {[line.compartment.key === "together" ? null : line.compartment.label,
                      line.compartment.reason ? UNALLOCATED_REASONS[line.compartment.reason] : null,
                      line.pages.length > 0 ? `p. ${line.pages.join(", ")}` : "toutes les pages"].filter(Boolean).join(" · ")}
                  </span>
                </th>
                {/* Wrapped rather than cut: on a phone the three columns share 340 px and a line's title is what the
                    estimator checks. */}
                <td className="py-2 align-top whitespace-normal [overflow-wrap:anywhere]">
                  <span className="block">{line.change === "created" ? "À créer" : line.title ?? "Sans titre"}</span>
                  <span className="block text-muted-foreground">{TARGET_LABELS[line.target]}</span>
                </td>
                <td data-figure="" className="py-2 align-top"><LineQuantity line={line} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="m-0 text-xs text-muted-foreground">
        Seules les quantités changent : prix, fournisseurs, heures, coefficients, TVA et remises des lignes existantes restent ;
        une ligne créée n’a pas de prix.
      </p>
    </TaskSection>
  );
}

const NOT_SENT_SIGNS: Record<Preview["not_sent"][number]["reason"], StateSignKind> = {
  set_aside: "manual", not_accepted: "proposed", not_found: "manual", uncertain: "proposed", empty: "manual",
  vertical_history_ambiguous: "blocking", vertical_reattach: "blocking", vertical_target_unavailable: "blocking",
  unit_incompatible: "blocking", hypothesis_not_included: "proposed", rule_skip: "manual", affaire_entry: "proposed",
  no_answer: "manual", left_out: "manual", entry_suspended: "blocking", superseded: "blocking",
};

/** A group of postes that stay lists their names; beyond this many, they fold under « Voir la liste ». */
const NOT_SENT_NAMES_SHOWN = 8;

/**
 * The postes that do not leave, grouped by their reason: a reason said once with its count, its postes' names listed
 * under it (folded only beyond NOT_SENT_NAMES_SHOWN); a poste alone with its reason is said in one row.
 */
function NotSentGroups({ entries }: { entries: Preview["not_sent"] }) {
  const groups = new Map<string, Preview["not_sent"]>();
  for (const entry of entries) {
    const key = `${entry.reason}\u0000${entry.message}`;
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return (
    <ul aria-label="Postes non envoyés" className="m-0 flex list-none flex-col p-0 text-sm">
      {[...groups.values()].map((group) => {
        const [first] = group;
        const sign = <StateSign kind={NOT_SENT_SIGNS[first.reason]} className="mt-1" />;
        const reason = (
          <span className="min-w-0 flex-1"><span className="font-medium">{plural(group.length, "poste", "postes")}</span>
            <span className="text-muted-foreground"> · {first.message}</span></span>
        );
        const names = (
          <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0 ps-6">
            {group.map((entry) => (
              <li key={entry.item_id} data-testid={`item-send-not-sent-${entry.item_id}`}>{entry.label}</li>
            ))}
          </ul>
        );
        return (
          <li key={`${first.reason}-${first.message}`} className="border-t border-border-subtle py-2 first:border-t-0 first:pt-0">
            {group.length === 1 ? (
              <div className="flex items-start gap-2" data-testid={`item-send-not-sent-${first.item_id}`}>
                {sign}
                <span className="min-w-0"><span className="font-medium">{first.label}</span>
                  <span className="text-muted-foreground"> · {first.message}</span></span>
              </div>
            ) : group.length <= NOT_SENT_NAMES_SHOWN ? (
              <>
                <div className="flex items-start gap-2">{sign}{reason}</div>
                {names}
              </>
            ) : (
              <details className="group">
                <summary className="flex cursor-pointer list-none items-start gap-2 [&::-webkit-details-marker]:hidden">
                  {sign}{reason}
                  <span className="shrink-0 text-xs text-muted-foreground underline-offset-2 group-open:hidden hover:underline">Voir la liste</span>
                  <span className="hidden shrink-0 text-xs text-muted-foreground underline-offset-2 group-open:inline hover:underline">Masquer</span>
                </summary>
                {names}
              </details>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * « Ce qui ne part pas »: the postes of the plan that stay, every part of an answer that does not enter the estimate, and
 * each poste's vertical part, which belongs to no plan (lot 2c).
 */
export function ItemSendNotSent({ data, labels }: { data: Preview; labels: ReadonlyMap<string, string> }) {
  const vertical = data.vertical_parts ?? [];
  if (data.not_sent.length === 0 && data.parts_not_sent.length === 0 && data.not_added.length === 0 && vertical.length === 0) return null;
  const staying = new Set(data.not_sent.map((entry) => entry.item_id)).size;
  return (
    <TaskSection id="item-send-not-sent" title="Ce qui ne part pas" count={staying > 0 ? plural(staying, "poste", "postes") : undefined}>
      {data.not_sent.length > 0 ? <NotSentGroups entries={data.not_sent} /> : null}
      {data.parts_not_sent.length > 0 ? (
        <div className="-mx-6 overflow-x-auto" role="region" aria-label="Parts non envoyées, défilement" tabIndex={0}>
          <table className="register-table" data-register="synthese" aria-label="Parts non envoyées">
            <thead><tr><th scope="col">Poste</th><th scope="col">Motif</th><th scope="col" data-figure="">Quantité</th></tr></thead>
            <tbody>
              {data.parts_not_sent.map((part, index) => (
                <tr key={`${part.item_id}-${part.observation_ids.join(",")}-${index}`}>
                  <th scope="row" className="py-2 align-top font-sans text-sm font-medium normal-case tracking-normal text-foreground">
                    <span className="block whitespace-normal">{labels.get(part.item_id) ?? "Poste"}</span>
                    <span className="block font-normal text-muted-foreground">{part.pages.length > 0 ? `p. ${part.pages.join(", ")}` : "toutes les pages"}</span>
                  </th>
                  <td className="whitespace-normal py-2 align-top">{part.message}</td>
                  <td data-figure="" className="py-2 align-top">
                    {formatItemSendQuantity(part.quantity, part.unit)}
                    {part.kind === "entered" ? <span className="block font-sans text-xs text-muted-foreground">saisi</span>
                      : part.kind === "verified_count" ? <span className="block font-sans text-xs text-muted-foreground">Comptage vérifié</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {vertical.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm" aria-label="Liaisons verticales des postes">
          {vertical.map((part) => (
            <li key={part.item_id}><span className="font-medium">{part.label}</span> · <span>{part.message}</span></li>
          ))}
        </ul>
      ) : null}
      {data.not_added.length > 0 ? (
        <p className="m-0 text-xs text-muted-foreground">
          {plural(data.not_added.length, "lecture conservée", "lectures conservées")} sans être ajoutée{data.not_added.length > 1 ? "s" : ""} :
          une autre lecture d’un objet déjà compté, ou un indice qui n’est pas une mesure.
        </p>
      ) : null}
    </TaskSection>
  );
}

/** What a mapping rule does to an item here: never a price, an ouvrage only named. */
export function ItemSendRules({ rules }: { rules: Preview["rules"] }) {
  const shown = rules.filter((rule) => rule.message);
  if (shown.length === 0) return null;
  return (
    <TaskSection id="item-send-rules" title="Règles de correspondance" count={shown.length}>
      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
        {shown.map((rule) => (
          <li key={`${rule.item_id}-${rule.effect}`}>
            <span className="font-medium">{rule.label}</span>{rule.rule_name ? ` (« ${rule.rule_name} »)` : ""} : {rule.message}
            {rule.assembly?.name ? ` Ouvrage indiqué : « ${rule.assembly.name} ».` : ""}
          </li>
        ))}
      </ul>
    </TaskSection>
  );
}

/** Why nothing can be confirmed, in the body of a screen without a footer: its reason, and where to act instead. */
export function ItemSendBlocked({ blocked }: { blocked: NonNullable<Preview["blocked"]> }) {
  return (
    <Alert variant={blocked.reason === "choose_destination" ? "info" : "warning"}>
      <p>{blocked.message}</p>
      {blocked.href ? (
        <p className="mt-2">
          <Link className="font-medium underline underline-offset-2" href={blocked.href}>
            {blocked.reason === "already_sent" ? "Ouvrir le devis sur la ligne écrite" : "Confirmer l’import du DPGF"}
          </Link>
        </p>
      ) : null}
    </Alert>
  );
}

/** Why nothing can be confirmed, said in the footer: its reason, beside the confirmation it disables. */
export function itemSendBlockedNote(blocked: NonNullable<Preview["blocked"]>): ReactNode {
  return (
    <>
      <StateSign kind={blocked.reason === "choose_destination" ? "proposed" : "blocking"} />
      <span>{blocked.message}</span>
    </>
  );
}
