import type { ItemListTemplatePreview } from "./item-list-template-contracts";
import { templatePosteDrafts, type PosteTemplate } from "./plumbing-template";
import { createPosteRevision, digestPosteFacts, posteOriginKey, type Poste, type PosteDraft, type PosteListScope,
  type PosteRevision } from "./poste-list";

type ReviewSection = ItemListTemplatePreview["sections"][number];

/** The heading of a template identifies its source, so only its family is part of the poste's definition. */
function definitionKey(item: PosteDraft) {
  const section = item.origin.kind === "template" ? item.sections.slice(1) : item.sections;
  return digestPosteFacts([item.label, item.expectedUnit, item.measurementBasis, item.qualifiers,
    section.map(({ title }) => title), item.synonyms ?? []]);
}

/** A template application appends new definitions and keeps every current poste with its own facts and identity. */
export function reviewItemListTemplate(scope: PosteListScope, current: PosteRevision | null, template: PosteTemplate,
  registeredSources: ReadonlyMap<string, string> = new Map()) {
  const existing = current?.items ?? [];
  const byOrigin = new Map(existing.map(item => [posteOriginKey(item.origin), item]));
  const byId = new Map(existing.map(item => [item.id, item]));
  const draftsWithKnownItems = templatePosteDrafts(template).map(draft => {
    const sourceKey = posteOriginKey(draft.origin);
    const registeredId = registeredSources.get(sourceKey) ?? current?.acceptedSources?.[sourceKey];
    return { draft, sourceKey, registeredId,
      previous: byOrigin.get(sourceKey) ?? (registeredId ? byId.get(registeredId) : undefined) };
  });
  // Reserve stable identities before relating a new source to an exact definition.
  const reserved = new Set(draftsWithKnownItems.flatMap(({ previous }) => previous ? [previous.id] : []));
  const identical = new Map<string, Poste[]>();
  for (const item of existing) {
    if (reserved.has(item.id)) continue;
    const key = definitionKey(item);
    const group = identical.get(key);
    if (group) group.push(item);
    else identical.set(key, [item]);
  }
  const incoming = new Map<string, number>();
  for (const { draft, previous, registeredId } of draftsWithKnownItems) {
    if (previous || registeredId) continue;
    const key = definitionKey(draft);
    incoming.set(key, (incoming.get(key) ?? 0) + 1);
  }
  const sections = new Map(template.families.map(({ id, title }): [string, ReviewSection] => [id, { title, lines: [] }]));
  const additions: PosteDraft[] = [];
  const continuities: Array<{ sourceKey: string; itemId: string }> = [];

  for (const { draft, previous, sourceKey, registeredId } of draftsWithKnownItems) {
    const label = draft.label;
    const unit = draft.expectedUnit;
    const facts = { label, unit };
    let line: ReviewSection["lines"][number];
    if (previous) {
      line = {
        ...facts,
        ...(previous.label !== label && { current_label: previous.label }),
        ...(previous.expectedUnit === unit
          ? { change: "retained" }
          : { change: "unit_conflict", current_unit: previous.expectedUnit }),
      };
    } else {
      const key = definitionKey(draft);
      const matches = identical.get(key);
      const matchingIncoming = incoming.get(key) ?? 0;
      if (!registeredId && matches?.length === 1 && matchingIncoming === 1) {
        continuities.push({ sourceKey, itemId: matches[0].id });
        line = { ...facts, change: "retained" };
      } else {
        additions.push(draft);
        const ambiguous = !registeredId && matches?.length && (matches.length > 1 || matchingIncoming > 1);
        line = { ...facts, change: "added", ...(ambiguous && { ambiguous_match: true }) };
      }
    }
    sections.get(draft.origin.familyId)!.lines.push(line);
  }
  const prior = current && continuities.length ? { ...current, acceptedSources: {
    ...current.acceptedSources, ...Object.fromEntries(continuities.map(({ sourceKey, itemId }) => [sourceKey, itemId])),
  } } : current;
  return {
    revision: createPosteRevision(scope, [...existing, ...additions], prior ?? undefined),
    continuities,
    retained_count: existing.length,
    sections: [...sections.values()],
  };
}
