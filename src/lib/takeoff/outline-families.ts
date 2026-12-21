import { foldWords } from "@/lib/text/fold";

import { categoryKey, type OutlineSection } from "./estimate-outline";
import { flattenSections, type OutlineDraft } from "./estimate-outline-draft";

type Branch = OutlineDraft["sections"][number];
const prefix = /^(?:lot\s*)?0*(\d{1,4}[a-z]?)\s*(?:[·:–—-]\s*|$)/iu;
const parts = (title: string) => title.replace(/[’‘]/gu, "'").split(/\s*(?:–|—|·|:)\s*|\s+-\s+/u);
const lotNumber = (title: string) => title.match(prefix)?.[1].toLowerCase();

// Only the declared trade can disambiguate these abbreviations. Never infer
// a trade from another plan or discard a different lot number.
function familyTitle(title: string, lot: string) {
  const declared = lot.match(prefix);
  const number = /^lot\s*\d/iu.test(title) && title.match(prefix);
  if (number && (!declared || number[1].toLowerCase() !== declared[1].toLowerCase())) return title;
  const trade = foldWords(lot.slice(declared?.[0].length ?? 0));
  const names = parts(number ? title.slice(number[0].length) : title);
  if (number && names.length > 1 && trade && foldWords(names[0]) === trade) names.shift();
  const family = names.join(" – ") || title;
  if (!/\b(?:plomberie|sanitaire|sanitaires)\b/u.test(trade)) return family;
  const water = foldWords(family).replace(/\breseaux\b/gu, "reseau");
  if (/^reseau (?:ef|(?:d )?eau froide)$/u.test(water)) return "Réseau d'eau froide";
  if (/^reseau (?:ecs|(?:d )?eau chaude sanitaire)$/u.test(water)) return "Réseau d'eau chaude sanitaire";
  if (/^(?:robinetterie (?:de|du) reseau ef|reseau ef robinetterie)$/u.test(water)) return "Robinetterie du réseau d'eau froide";
  return family;
}

/** Project automatic categories onto stable paths, including drafts saved before
 * grouping. A key from an estimate, a sealed list or a user edit is not inferred. */
export function groupOutline(base: { sections: OutlineSection[]; count: number }, draft: OutlineDraft, lotName?: string | null) {
  const lot = lotName?.trim() ?? "";
  const branches = new Map([...flattenSections(base.sections), ...draft.sections].map(b => [b.key, b]));
  const aliases = new Map<string, string>();
  const titles = new Map<string, string>();
  const uncertain = new Set<string>();
  const resolve = (key: string) => aliases.get(key) ?? key;
  const protectedRoots = new Set<string>();
  const rootsByKey = new Map<string, Branch>();
  function classify(branch: Branch) {
    if (branch.key !== categoryKey(branch.parent, branch.title)) return;
    const parent = branch.parent && resolve(branch.parent);
    const title = parent ? branch.title : familyTitle(branch.title, lot);
    const key = categoryKey(parent, title);
    if (key !== branch.key) aliases.set(branch.key, key);
    if (title !== branch.title) titles.set(branch.key, title);
  }
  // Draft order can differ from tree order after a move.
  const children = Map.groupBy([...branches.values()], branch => branch.parent);
  function visit(parent: string | null, root?: Branch) {
    for (const branch of children.get(parent) ?? []) {
      rootsByKey.set(branch.key, root ?? branch);
      classify(branch);
      visit(branch.key, root ?? branch);
    }
  }
  visit(null);

  // An old move can put the destination below the source. Never project a
  // branch onto a different parent or create a self-reference in the draft.
  for (const [source, target] of aliases) {
    const previous = branches.get(target);
    const parent = branches.get(source)!.parent;
    if (previous && previous.parent !== (parent && resolve(parent))) protectedRoots.add(rootsByKey.get(source)!.key);
  }
  // If two separately instructed branches converge, keep both original paths.
  const instructions = Map.groupBy(draft.instructions ?? [], note => resolve(note.branch));
  for (const notes of instructions.values()) if (notes.length > 1) {
    for (const note of notes) {
      const branch = rootsByKey.get(note.branch);
      if (branch) protectedRoots.add(branch.key);
    }
  }
  function keep(key: string) {
    aliases.delete(key);
    titles.delete(key);
    uncertain.add(key);
    for (const child of children.get(key) ?? []) keep(child.key);
  }
  for (const key of protectedRoots) keep(key);

  const roots = children.get(null) ?? [];
  const rootTitles = new Set(roots.map(root => foldWords(root.title)));
  for (const root of roots) {
    if (!/^lot\s*\d/iu.test(root.title) || aliases.has(root.key)) continue;
    const plain = root.title.replace(prefix, "");
    if (plain !== root.title && rootTitles.has(foldWords(plain))) uncertain.add(root.key);
  }
  const declared = lotNumber(lot);
  const tradeOf = (title: string) => /^lot\s*\d/iu.test(title) ? lotNumber(title) : declared;
  const nodes = new Map<string, OutlineSection>();
  const sections: OutlineSection[] = [];
  function collect(node: OutlineSection, list: OutlineSection[], ambiguous: boolean, trade: string | undefined) {
    const key = resolve(node.key);
    const check = ambiguous || uncertain.has(node.key);
    let target = nodes.get(key);
    if (!target) {
      target = { key, title: titles.get(node.key) ?? node.title, count: 0, lines: [], children: [] };
      list.push(target);
      nodes.set(key, target);
    }
    target.count += node.count;
    // Keep original line keys, quantities and source evidence, even for identical designations.
    for (const line of node.lines) {
      const suggested = line.suggestion && rootsByKey.get(line.suggestion);
      const differentLot = suggested && tradeOf(suggested.title) !== trade;
      target.lines.push({ ...line, ...(line.suggestion && { suggestion: resolve(line.suggestion) }),
        ...((check || differentLot) && { ambiguous: true }) });
    }
    for (const child of node.children) collect(child, target.children, check, trade);
  }
  for (const node of base.sections) collect(node, sections, false, tradeOf(node.title));
  const saved = new Map<string, Branch>();
  for (const branch of draft.sections) {
    const key = resolve(branch.key);
    // An operator may have renamed or moved the retained chapter.
    if (!saved.has(key) || key === branch.key) saved.set(key, { key, parent: branch.parent && resolve(branch.parent),
      title: titles.get(branch.key) ?? branch.title });
  }
  const outline: OutlineDraft = { ...draft, sections: [...saved.values()],
    focus: draft.focus && resolve(draft.focus),
    moves: draft.moves.map(move => ({ ...move, parent: resolve(move.parent) })),
    answers: draft.answers?.map(answer => ({ ...answer, branch: resolve(answer.branch) })),
    instructions: draft.instructions?.map(note => ({ ...note, branch: resolve(note.branch) })) };
  return { base: { sections, count: base.count }, outline, aliases };
}
