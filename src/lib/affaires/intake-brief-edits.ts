import {
  BRIEF_REVIEW_FIELDS,
  BRIEF_REVIEW_SECTIONS,
  type AffaireIntakeBriefDraft as Draft,
  type BriefReviewSection,
} from "@/lib/affaires/intake";
import { INTAKE_PROFILE_KEY_NEEDS_LAUNCH } from "@/lib/affaires/intake-ai-settings";
import { isRecord } from "@/lib/value-guards";

type Edits = Partial<Record<BriefReviewSection, number[]>> & { summary?: true };

function readEdits(draft: Draft, metadata: Record<string, unknown>): Edits {
  const saved = metadata.member_edits;
  const edits: Edits = {};
  if (!isRecord(saved)) {
    // Before edit tracking, a team note had no source. Do not carry the
    // system's own unsourced profile notice forward as a member's decision.
    const notes = draft.vigilancePoints.flatMap((text, i) =>
      text === INTAKE_PROFILE_KEY_NEEDS_LAUNCH || draft.sources.some(source =>
        source.blockKey === "vigilance_points" && source.entryIndex === i) ? [] : [i]);
    return notes.length ? { vigilance_points: notes } : {};
  }
  if (saved.summary === true) edits.summary = true;
  for (const block of BRIEF_REVIEW_SECTIONS) {
    const indexes = saved[block];
    if (!Array.isArray(indexes)) continue;
    edits[block] = draft[BRIEF_REVIEW_FIELDS[block]].flatMap((_, i) => indexes.includes(i) ? [i] : []);
  }
  return edits;
}

// Only record positions in the current revision. Do not copy the user's text
// into metadata or let a previous position attach to an unrelated suggestion.
export function trackBriefEdits(previous: Draft, next: Draft, metadata: Record<string, unknown>): Edits {
  const current = readEdits(previous, metadata);
  const edits: Edits = {};
  if (current.summary || previous.summary !== next.summary) edits.summary = true;
  for (const block of BRIEF_REVIEW_SECTIONS) {
    const key = BRIEF_REVIEW_FIELDS[block];
    const indexes = next[key].flatMap((text, i) => {
      const from = previous[key].indexOf(text);
      return from < 0 || current[block]?.includes(from) ? [i] : [];
    });
    if (indexes.length) edits[block] = indexes;
  }
  return edits;
}

/** Merge only member-entered text. The document inventory, generated warnings
 * and source links always come from the new revision, including after a handoff. */
export function restoreBriefEdits(previous: Draft, generated: Draft, metadata: Record<string, unknown>) {
  const current = readEdits(previous, metadata);
  const draft = { ...generated };
  const edits: Edits = {};
  if (current.summary) {
    edits.summary = true;
    draft.summary = previous.summary;
    draft.summaryEdited = true;
    draft.sources = draft.sources.filter(source => source.blockKey !== "summary");
  }
  for (const block of BRIEF_REVIEW_SECTIONS) {
    const key = BRIEF_REVIEW_FIELDS[block];
    const manual = current[block]?.map(index => previous[key][index]);
    if (!manual?.length) continue;
    const items = [...manual];
    // Match normalizeAffaireIntakeTextList on read. A duplicate that disappears
    // on reload would otherwise shift every subsequent document link.
    const positions = new Map<number, number>();
    const indexes = new Map(items.map((text, i) => [text.trim().toLowerCase(), i]));
    generated[key].forEach((text, index) => {
      const label = text.trim().toLowerCase();
      const found = indexes.get(label);
      if (found !== undefined) {
        if (found >= manual.length) positions.set(index, found);
        return;
      }
      if (!label || items.length >= 12) return;
      indexes.set(label, items.length);
      positions.set(index, items.length);
      items.push(text);
    });
    draft[key] = items;
    edits[block] = manual.map((_, i) => i);
    const linked = new Set<string>();
    draft.sources = draft.sources.flatMap(source => {
      if (source.blockKey !== block) return [source];
      const entryIndex = positions.get(source.entryIndex);
      if (entryIndex === undefined) return [];
      const id = entryIndex + ":" + source.sourceDocumentId;
      if (linked.has(id)) return [];
      linked.add(id);
      return [{ ...source, entryIndex }];
    });
  }
  return { draft, edits };
}
