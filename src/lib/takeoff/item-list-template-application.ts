import type { ItemListTemplatePreview } from "./item-list-template-contracts";
import { templatePosteDrafts, type PosteTemplate } from "./plumbing-template";
import { createPosteRevision, digestPosteFacts, posteOriginKey, type PosteDraft, type PosteListScope, type PosteRevision } from "./poste-list";

type ReviewSection = ItemListTemplatePreview["sections"][number];

/** The heading of a template identifies its source, so only its family is part of the poste's definition. */
function definitionKey(item: PosteDraft) {
  const section = item.origin.kind === "template" ? item.sections.slice(1) : item.sections;
  return digestPosteFacts([item.label, item.expectedUnit, item.measurementBasis, item.qualifiers,
    section.map(({ title }) => title), item.synonyms ?? []]);
}

/** A template application appends new definitions and keeps every current poste with its own facts and identity. */
export function reviewItemListTemplate(scope: PosteListScope, current: PosteRevision | null, template: PosteTemplate) {
  const existing = current?.items ?? [];
  const byOrigin = new Map(existing.map(item => [posteOriginKey(item.origin), item]));
  const byId = new Map(existing.map(item => [item.id, item]));
  const draftsWithKnownItems = templatePosteDrafts(template).map(draft => {
    const key = posteOriginKey(draft.origin);
    return { draft, previous: byOrigin.get(key) ?? byId.get(current?.acceptedSources?.[key] ?? "") };
  });
  // An exact definition can account for only one line, after reserving the stable identities in all families.
  const reserved = new Set(draftsWithKnownItems.flatMap(({ previous }) => previous ? [previous.id] : []));
  const identical = new Map<string, number>();
  for (const item of existing) {
    if (reserved.has(item.id)) continue;
    const key = definitionKey(item);
    identical.set(key, (identical.get(key) ?? 0) + 1);
  }
  const sections = new Map(template.families.map(({ id, title }): [string, ReviewSection] => [id, { title, lines: [] }]));
  const additions: PosteDraft[] = [];

  for (const { draft, previous } of draftsWithKnownItems) {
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
      const remaining = identical.get(key) ?? 0;
      if (remaining > 0) {
        identical.set(key, remaining - 1);
        line = { ...facts, change: "retained" };
      } else {
        additions.push(draft);
        line = { ...facts, change: "added" };
      }
    }
    sections.get(draft.origin.familyId)!.lines.push(line);
  }
  return {
    revision: createPosteRevision(scope, [...existing, ...additions], current ?? undefined),
    retained_count: existing.length,
    sections: [...sections.values()],
  };
}
