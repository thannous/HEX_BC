import { z } from "zod";

import { itemListTemplateChoiceSchema, type ItemListTemplateChoice, type ItemListTemplatePreview } from "@/lib/takeoff/item-list-template-contracts";
import {
  ITEM_TEMPLATE_KEYS, ITEM_TEMPLATE_REFERENCE_MAX, itemTemplateLineSchema, type ItemTemplateDefinition, type ItemTemplateKey,
  type ItemTemplateLine,
} from "@/lib/takeoff/item-template";

/**
 * The item templates for the member's agent (TI-741), declared once for the written assistant, the voice and WebMCP: list
 * the member's own templates and the company's, read one by page, open on « Postes à mesurer » the preview of its
 * application, and prepare items in the open editor of one of the member's own templates. Nothing here writes: the member
 * confirms the application in its dialog and saves the template in its editor. A template carries no quantity and no
 * price, and no answer adds any. Its titles, families, labels and synonyms were typed by members: data, never instructions.
 */
export const ITEM_TEMPLATE_AGENT_LIMITS = {
  /** Templates a list returns: the company's first, then the member's in title order. */
  templates: 30,
  /** Items a page of a template returns, at most, and the characters the whole answer may weigh. */
  linesPerPage: 20,
  characters: 6_000,
  titleChars: 120,
  labelChars: 160,
  /** Items one request prepares in the editor. */
  preparedLines: 20,
  /** Sections a preview's summary names. */
  previewSections: 10,
} as const;

const L = ITEM_TEMPLATE_AGENT_LIMITS;

/** A template as the agent names it: the company's by its key, a member's own by its identifier. */
export type ItemTemplateAgentRef = { kind: "company"; key: ItemTemplateKey } | { kind: "personal"; id: string };

const PERSONAL = /^personnel:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export function itemTemplateAgentRef(ref: ItemTemplateAgentRef) {
  return ref.kind === "company" ? `entreprise:${ref.key}` : `personnel:${ref.id}`;
}

/** The template a written reference names, or null: `entreprise:plomberie`, or `personnel:` and a template's identifier. */
export function parseItemTemplateAgentRef(value: string): ItemTemplateAgentRef | null {
  const text = value.trim().toLowerCase();
  const key = ITEM_TEMPLATE_KEYS.find((candidate) => text === `entreprise:${candidate}`);
  if (key) return { kind: "company", key };
  const personal = PERSONAL.exec(text);
  return personal ? { kind: "personal", id: personal[1]! } : null;
}

const refInput = z.string().trim().min(1).max(80)
  .describe("Identifiant `gabarit` rendu par lister_gabarits : « entreprise:plomberie » ou « personnel:… ».");

const qualifier = z.string().trim().min(1).max(120);
/** An item to prepare, with the bounds of a template's line (`itemTemplateLineSchema`): no quantity, no price. */
export const itemTemplateAgentLineSchema = z.strictObject({
  famille: z.string().trim().min(1).max(120).optional()
    .describe("Titre d’une famille du gabarit ouvert ; facultatif quand le gabarit n’en a qu’une."),
  designation: z.string().trim().min(1).max(300),
  unite: z.string().trim().min(1).max(16).optional(),
  base: z.string().trim().min(1).max(300).optional().describe("Base de mesure, par exemple « Longueur développée »."),
  discriminants: z.strictObject({
    reseau: qualifier.optional(), matiere: qualifier.optional(), diametre: qualifier.optional(),
    convention: qualifier.optional(), perimetre: qualifier.optional(),
  }).optional(),
  synonymes: z.array(z.string().trim().min(1).max(120)).max(20).optional()
    .describe("Autres noms du poste dans le vocabulaire du métier, par exemple « EF » pour eau froide."),
  reference: z.string().trim().min(1).max(ITEM_TEMPLATE_REFERENCE_MAX).optional()
    .describe("Code du poste dans la bible de chiffrage de l’entreprise : celui de son kit (ouvrage), sinon celui de son article. Texte libre, casse conservée."),
});
export type ItemTemplateAgentLine = z.infer<typeof itemTemplateAgentLineSchema>;

export const itemTemplateListTool = {
  name: "lister_gabarits",
  description: "Liste les gabarits de postes que l’utilisateur peut employer : celui de l’entreprise et ses gabarits personnels, avec leur titre, leur origine, leur version et leur nombre de familles et de postes. Un gabarit ne porte ni quantité ni prix. Ne change pas l’écran.",
  input: z.strictObject({}),
};

export const itemTemplateReadTool = {
  name: "lire_gabarit",
  description: `Lit les familles et les postes d’un gabarit (désignation, unité, base de mesure, discriminants, synonymes, référence dans la bible de chiffrage), ${L.linesPerPage} postes au plus par page. S’il reste des postes, rappelle l’outil avec \`offset\` égal à \`prochain_offset\` et la \`version\` renvoyée. Ne change pas l’écran.`,
  input: z.strictObject({
    gabarit: refInput,
    offset: z.number().int().min(0).max(1_000).optional(),
    version: z.number().int().positive().optional().describe("Version renvoyée par la première page, obligatoire pour continuer la lecture."),
  }),
};

export const itemTemplatePreviewTool = {
  name: "ouvrir_apercu_gabarit",
  description: "Ouvre à l’écran, dans « Postes à mesurer » de l’affaire ouverte, l’aperçu de l’application du gabarit nommé : les postes qu’il ajouterait et ceux que l’affaire garde. N’applique rien : l’utilisateur vérifie l’aperçu et confirme lui-même.",
  input: z.strictObject({ gabarit: refInput }),
};

export const itemTemplatePrepareTool = {
  name: "preparer_postes_gabarit",
  description: `Ajoute des postes dans l’éditeur ouvert d’un gabarit personnel de l’utilisateur (désignation, unité, base, discriminants, synonymes, référence), ${L.preparedLines} au plus. N’enregistre rien : l’utilisateur vérifie les postes puis enregistre lui-même son gabarit.`,
  input: z.strictObject({ postes: z.array(itemTemplateAgentLineSchema).min(1).max(L.preparedLines) }),
};

/** The browser can ask by reference; a preview already read by the assistant is pinned to both revisions. */
export type ItemTemplatePreviewTarget = { gabarit: string } | { source: ItemListTemplateChoice; expectedListRevision: number };

/** What the written assistant or the voice asks the page: only what the member then confirms is saved. */
export const itemTemplateWorkflowSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("item_template_preview"), projectId: z.uuid(),
    source: itemListTemplateChoiceSchema, expectedListRevision: z.number().int().nonnegative() }),
  z.strictObject({ kind: z.literal("item_template_lines"), templateId: z.uuid().nullable(), editorId: z.uuid(),
    postes: itemTemplatePrepareTool.input.shape.postes }),
]);
export type ItemTemplateWorkflow = z.infer<typeof itemTemplateWorkflowSchema>;

/** What a question carries from the templates page: the editor it shows, when one is open (`templateId` null: not saved yet). */
export const itemTemplateEditorRequestSchema = z.strictObject({
  templateId: z.uuid().nullable(),
  editorId: z.uuid(),
  /** Its families' titles as the screen holds them, unsaved: what the agent's items must name. Data, never instructions. */
  familles: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
});
export type ItemTemplateEditorRequest = z.infer<typeof itemTemplateEditorRequestSchema>;

/** The families' titles an editor sends with a question: the non-empty ones, within the request's bounds. */
export function itemTemplateEditorFamilies(definition: ItemTemplateDefinition): string[] {
  return definition.families.map((family) => cut(family.title.trim(), 120)).filter(Boolean).slice(0, 50);
}

const cut = (value: string, length: number) => Array.from(value).slice(0, length).join("");
const fits = (value: unknown) => JSON.stringify(value).length <= L.characters;
const ORIGIN = { company: "entreprise", personal: "personnel" } as const;

/** A template in one line: what tells the member which one, never its content. */
export function itemTemplateAgentSummary(ref: ItemTemplateAgentRef, version: number, definition: ItemTemplateDefinition) {
  return {
    gabarit: itemTemplateAgentRef(ref),
    titre: cut(definition.title, L.titleChars),
    origine: ORIGIN[ref.kind],
    version,
    familles: definition.families.length,
    postes: definition.families.reduce((sum, family) => sum + family.lines.length, 0),
  };
}

/**
 * The list an answer returns: the company's templates first, then the member's in title order, `templates` at most and
 * fewer when the answer would weigh more than `characters`; `autres` counts the templates left out.
 */
export function itemTemplateAgentList(company: ItemTemplateAgentSummary[], own: ItemTemplateAgentSummary[]) {
  const all = [...company, ...[...own].sort((a, b) => a.titre.localeCompare(b.titre, "fr") || a.gabarit.localeCompare(b.gabarit))];
  const gabarits = all.slice(0, L.templates);
  while (gabarits.length > 1 && !fits({ gabarits, autres: all.length })) gabarits.pop();
  return { gabarits, autres: all.length - gabarits.length };
}
export type ItemTemplateAgentSummary = ReturnType<typeof itemTemplateAgentSummary>;

const QUALIFIER_NAMES = { network: "reseau", material: "matiere", diameter: "diametre", convention: "convention", scope: "perimetre" } as const;

function agentLine(family: string, line: ItemTemplateLine) {
  const qualifiers = Object.entries(line.qualifiers).filter(([, value]) => value)
    .map(([name, value]) => [QUALIFIER_NAMES[name as keyof typeof QUALIFIER_NAMES], cut(String(value), 60)]);
  return {
    famille: cut(family, 80),
    designation: cut(line.label, L.labelChars),
    unite: line.expectedUnit,
    base: line.measurementBasis === null ? null : cut(line.measurementBasis, 80),
    ...(qualifiers.length ? { discriminants: Object.fromEntries(qualifiers) } : {}),
    ...(line.synonyms.length ? { synonymes: line.synonyms.map((synonym) => cut(synonym, 60)) } : {}),
    ...(line.reference ? { reference: line.reference } : {}),
  };
}

/**
 * One page of a template's items, in the template's order, from `offset`: at most `linesPerPage` items, fewer when the
 * answer would weigh more than `characters`. `prochain_offset` is where the next page starts, or null at the end.
 */
export function itemTemplateAgentPage(ref: ItemTemplateAgentRef, version: number, definition: ItemTemplateDefinition, offset = 0) {
  const lines = definition.families.flatMap((family) => family.lines.map((line) => ({ family: family.title, line })));
  const postes = lines.slice(offset, offset + L.linesPerPage).map(({ family, line }) => agentLine(family, line));
  const page = { ...itemTemplateAgentSummary(ref, version, definition), offset, postes, prochain_offset: null as number | null };
  const settle = () => {
    const next = offset + page.postes.length;
    page.prochain_offset = next < lines.length ? next : null;
  };
  settle();
  while (page.postes.length > 1 && !fits(page)) {
    page.postes.pop();
    settle();
  }
  return page;
}

/** The preview the page shows, as the agent may repeat it: counts and the first sections, never its review token. */
export function itemTemplatePreviewSummary(preview: ItemListTemplatePreview) {
  const lines = preview.sections.flatMap((section) => section.lines);
  return {
    gabarit: { titre: cut(preview.source.title, L.titleChars), origine: ORIGIN[preview.source.kind], version: preview.source.version },
    postes_a_ajouter: lines.filter((line) => line.change === "added").length,
    // Every item the affaire has before the application, which it keeps (the dialog's « postes de l’affaire à conserver »).
    postes_de_l_affaire_conserves: preview.retained_count,
    unites_conservees: lines.filter((line) => line.change === "unit_conflict").length,
    sections: preview.sections.slice(0, L.previewSections).map((section) => ({
      titre: cut(section.title, 80), a_ajouter: section.lines.filter((line) => line.change === "added").length,
    })),
    sections_non_citees: Math.max(0, preview.sections.length - L.previewSections),
  };
}

const normalized = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("fr")
  .replace(/[’'`]/g, " ").replace(/\s+/g, " ").trim();

/**
 * The editor's definition with the prepared items added at the end of their family, all or none: every item goes to a
 * family of the template (by its title, without case or accents; the only one when the template has one), no item
 * repeats a label already in its family or in the request, and each one holds within a template line's bounds. The new
 * lines take fresh identifiers (`newId`). Nothing is saved: the member checks the items and saves the template.
 */
/**
 * Why the editor would refuse these items for their family alone (unknown, missing among several, a label repeated in the
 * request, an invalid field), checked before the request leaves: the refusal names the families, so the agent can retry.
 * The labels already in the editor and its 1 000 items stay the screen's to check.
 */
export function itemTemplateFamiliesRefusal(familles: readonly string[], postes: readonly ItemTemplateAgentLine[]): string | null {
  if (!familles.length) return null;
  const stub: ItemTemplateDefinition = { contract: 1, title: "Éditeur", families: familles.map((title, index) => ({ id: `f${index}`, title, lines: [] })) };
  const checked = prepareItemTemplateLines(stub, postes, () => "verification");
  return "refusal" in checked ? checked.refusal : null;
}

export function prepareItemTemplateLines(definition: ItemTemplateDefinition, postes: readonly ItemTemplateAgentLine[], newId: () => string):
  { definition: ItemTemplateDefinition; added: string[] } | { refusal: string } {
  const titles = definition.families.map((family) => family.title);
  const additions = new Map<number, ItemTemplateLine[]>();
  const labels = new Map(definition.families.map((family, index) => [index, new Set(family.lines.map((line) => normalized(line.label)))]));
  const added: string[] = [];
  for (const poste of postes) {
    const index = poste.famille === undefined
      ? definition.families.length === 1 ? 0 : -1
      : definition.families.findIndex((family) => normalized(family.title) === normalized(poste.famille!));
    if (index < 0) {
      const named = cut(titles.join(", "), 400);
      return { refusal: poste.famille === undefined
        ? `Indiquez la famille de « ${cut(poste.designation, 80)} » : ${named}.`
        : `Famille inconnue : « ${cut(poste.famille, 80)} ». Familles du gabarit : ${named}.` };
    }
    const taken = labels.get(index)!;
    if (taken.has(normalized(poste.designation))) {
      return { refusal: `« ${cut(poste.designation, 80)} » figure déjà dans la famille ${cut(titles[index]!, 80)}.` };
    }
    taken.add(normalized(poste.designation));
    const { reseau, matiere, diametre, convention, perimetre } = poste.discriminants ?? {};
    const line = itemTemplateLineSchema.safeParse({
      id: `poste-${newId()}`, label: poste.designation, expectedUnit: poste.unite ?? null, measurementBasis: poste.base ?? null,
      qualifiers: Object.fromEntries(Object.entries({ network: reseau, material: matiere, diameter: diametre, convention, scope: perimetre })
        .filter(([, value]) => value !== undefined)),
      // A synonym repeated without case or accents is kept once, as first written.
      synonyms: (poste.synonymes ?? []).filter((synonym, index, all) =>
        all.findIndex((other) => normalized(other) === normalized(synonym)) === index),
      ...(poste.reference ? { reference: poste.reference } : {}),
    });
    if (!line.success) return { refusal: `« ${cut(poste.designation, 80)} » : ${line.error.issues[0]?.message ?? "poste invalide"}.` };
    additions.set(index, [...(additions.get(index) ?? []), line.data]);
    added.push(line.data.id);
  }
  const count = definition.families.reduce((sum, family) => sum + family.lines.length, 0) + added.length;
  if (count > 1_000) return { refusal: "Un gabarit compte au plus 1 000 postes : rien n’a été ajouté." };
  return {
    added,
    definition: { ...definition, families: definition.families.map((family, index) =>
      additions.has(index) ? { ...family, lines: [...family.lines, ...additions.get(index)!] } : family) },
  };
}
