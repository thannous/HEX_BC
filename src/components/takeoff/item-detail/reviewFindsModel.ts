import { companionUnit, FOUND_COMPANIONS, foundArticleQualifiers, proposeFoundArticles, proposeFoundPostes, type FoundProposal } from "@/lib/takeoff/found-articles";
import type { FindCommand, FindsView, UnlistedFind } from "@/lib/takeoff/unlisted-finds";

export type AddCommand = Extract<FindCommand, { kind: "add" }>;
type AddEntry = AddCommand["entries"][number];

/** The units a poste mostly takes, one tap each; « Autre » opens a field for the rest. */
export const QUICK_UNITS = ["u", "m", "m²", "ens"] as const;
export const OTHER_UNIT = "autre";

/** A poste to create from a find. A companion (its insulation, its sleeve…) names the base poste it goes with. */
export type PosteDraft = { id: string; label: string; unit: string; other: boolean; companion?: string; base?: string };
/**
 * What the estimator makes of one find before adding it: its postes, why they were proposed split (null once kept as
 * one), and the section they go in (« default », « new » or an existing section's id). `revision` is the list it was
 * judged against: a re-read never moves it (a change by someone else must come back as a conflict); only this window's
 * own add, or the person pressing again once told the list changed, does.
 */
export type FindDraft = {
  revision: number;
  postes: PosteDraft[];
  why: string | null;
  splitting: boolean;
  section: string;
  sectionTitle: string;
};

const poste = (label: string, unit: string, extra: Partial<PosteDraft> = {}): PosteDraft => ({
  id: crypto.randomUUID(), label, unit, other: Boolean(unit) && !(QUICK_UNITS as readonly string[]).includes(unit), ...extra,
});

const quoteList = (mentions: string[]) => mentions.map((mention) => `« ${mention} »`).join(" et ");

/** Why the proposal split the find, in one line; null when it proposes one poste. */
export function proposalWhy({ postes, diameters, companions }: FoundProposal): string | null {
  if (postes.length < 2) return null;
  const parts = [];
  if (diameters.length > 1) parts.push(`un poste par diamètre (${diameters.join(", ")})`);
  if (companions.length) {
    const sources = new Set(companions.map(({ seenIn }) => seenIn));
    const who = sources.size > 1 ? "la désignation et la preuve mentionnent"
      : sources.has("evidence") ? "la preuve mentionne" : "la désignation mentionne";
    parts.push(`${who} ${quoteList(companions.map(({ mention }) => mention))}`);
  }
  return `Proposé : ${parts.join(", et ")}`;
}

export function draftFor(find: UnlistedFind, revision: number): FindDraft {
  const proposal = proposeFoundPostes(find);
  let base: string | undefined;
  const postes = proposal.postes.map((article) => {
    const draft = poste(article.label, article.unit, article.companion ? { companion: article.companion, base } : {});
    if (!article.companion) base = draft.id;
    return draft;
  });
  return { revision, postes, why: proposalWhy(proposal), splitting: false, section: "default", sectionTitle: "" };
}

/** Back to one poste, as the find was read: its own designation and the unit it suggests alone. */
export function keepOne(find: UnlistedFind, draft: FindDraft): FindDraft {
  const [{ unit }] = proposeFoundArticles(find.designation);
  return { ...draft, postes: [poste(find.designation, unit)], why: null, splitting: false };
}

/** The base postes still lacking a companion of this kind. */
export function basesWithout(draft: FindDraft, key: string) {
  return draft.postes.filter((entry) => !entry.companion
    && !draft.postes.some((other) => other.companion === key && other.base === entry.id));
}

/** A companion of this kind after each base poste lacking one; the first added is returned for the focus. */
export function withCompanion(draft: FindDraft, key: string): { draft: FindDraft; added: string | null } {
  const kind = FOUND_COMPANIONS.find((entry) => entry.key === key);
  const bases = basesWithout(draft, key);
  if (!kind || !bases.length) return { draft, added: null };
  const postes = [...draft.postes];
  let added: string | null = null;
  for (const base of bases) {
    const companion = poste(kind.designation(base.label.trim()), companionUnit(kind, base.label), { companion: kind.key, base: base.id });
    added ??= companion.id;
    // After the base and the companions it already has.
    let at = postes.indexOf(base) + 1;
    while (postes[at]?.base === base.id) at += 1;
    postes.splice(at, 0, companion);
  }
  return { draft: { ...draft, postes, splitting: true }, added };
}

/** Another poste of the find, its designation to write, in the first poste's unit. */
export function withOtherPoste(draft: FindDraft): { draft: FindDraft; added: string } {
  const first = draft.postes[0];
  const added = poste("", first?.unit ?? "", { other: first?.other ?? false });
  return { draft: { ...draft, postes: [...draft.postes, added], splitting: true }, added: added.id };
}

export function withoutPoste(draft: FindDraft, id: string): FindDraft {
  const postes = draft.postes.filter((entry) => entry.id !== id).map((entry) => entry.base === id ? { ...entry, base: undefined } : entry);
  return { ...draft, postes, why: postes.length > 1 ? draft.why : null };
}

/** What keeps the draft from being added, said to the person; null when it can go. */
export function draftProblem(draft: FindDraft): string | null {
  if (draft.postes.some(({ label, unit }) => !label.trim() || !unit.trim())) return "Renseignez une désignation et une unité pour chaque poste.";
  if (draft.section === "new" && !draft.sectionTitle.trim()) return "Nommez la nouvelle section.";
  return null;
}

/** The add command's entries for one find: numbered articles when split, each with its own qualifiers. */
export function entriesOf(find: UnlistedFind, draft: FindDraft): AddEntry[] {
  const section: AddEntry["section"] = draft.section === "default" ? { kind: "default" }
    : draft.section === "new" ? { kind: "new", title: draft.sectionTitle.trim() } : { kind: "existing", itemId: draft.section };
  return draft.postes.map((entry, offset) => {
    const label = entry.label.trim();
    const qualifiers = foundArticleQualifiers(label);
    return {
      jobId: find.jobId, index: find.index, label, unit: entry.unit.trim(), section,
      ...(draft.postes.length > 1 ? { article: offset + 1 } : {}),
      ...(qualifiers ? { qualifiers } : {}),
    };
  });
}

/** What the plan says, in its own words when the evidence quotes it (« … »): shown large, the sentence under it. */
export function quotedEvidence(evidence: string): { quote: string | null; sentence: string } {
  const quotes = [...evidence.matchAll(/«\s*([^»]+?)\s*»/gu)].map((match) => match[1]);
  return { quote: quotes.length ? quotes.map((quote) => `« ${quote} »`).join(", ") : null, sentence: evidence };
}

type Decision = FindsView["decisions"][number];
/** A row of the window: a find to sort, or one decided (added as postes, or dismissed with its reason). */
export type FindRow =
  | { index: number; find: UnlistedFind; status: "todo" }
  | { index: number; find: UnlistedFind; status: "added"; postes: number; toMeasure: boolean; decision: Decision | null }
  | { index: number; find: UnlistedFind; status: "dismissed"; decision: Decision };

/** Adds made in this window since it opened: the postes they created, the ones still to measure. */
export type SessionAdd = { intent: string; counts: Record<number, number>; itemIds: string[] };

/**
 * Every find of this reading of the plan, in the order of the plan (page, then as read): those to sort and those
 * decided, in place. Only this job's decisions: an earlier reading's are the Métrés page's business.
 */
export function findRows(finds: UnlistedFind[], decisions: Decision[], adds: SessionAdd[], measured: ReadonlySet<string>): FindRow[] {
  const rows = new Map<number, FindRow>();
  for (const decision of decisions) {
    const current = rows.get(decision.index);
    if (decision.itemId) {
      rows.set(decision.index, { index: decision.index, find: decision, status: "added", toMeasure: false, decision,
        postes: (current?.status === "added" ? current.postes : 0) + 1 });
    } else rows.set(decision.index, { index: decision.index, find: decision, status: "dismissed", decision });
  }
  for (const find of finds) if (!rows.has(find.index)) rows.set(find.index, { index: find.index, find, status: "todo" });
  for (const add of adds) {
    const waiting = add.itemIds.some((id) => !measured.has(id));
    for (const [key, count] of Object.entries(add.counts)) {
      const row = rows.get(Number(key));
      if (!row) continue;
      rows.set(row.index, { index: row.index, find: row.find, status: "added", postes: count, toMeasure: waiting,
        decision: row.status === "added" ? row.decision : null });
    }
  }
  return [...rows.values()].sort((a, b) => a.find.page - b.find.page || a.index - b.index);
}
