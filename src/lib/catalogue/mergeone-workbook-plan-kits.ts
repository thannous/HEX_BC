import { normalizedReference } from "@/lib/catalogue/product-price-template-client";
import {
  KIT_COLUMNS,
  KIT_LINE_COLUMNS,
  KIT_LINE_TYPES,
  MERGEONE_SHEETS,
  MERGEONE_WORKBOOK_MAX_KIT_LINES,
  NO,
  YES,
  cellText,
  isWorkbookId,
  parseWorkbookCents,
  parseWorkbookNumber,
  parseYesNo,
  workbookKey,
  type KitColumnKey,
  type KitLineColumnKey,
  type KitLineCostType,
  type MergeOneColumn,
  type MergeOneDataSheetKey,
} from "@/lib/catalogue/mergeone-workbook-format";
import type { MergeOneRawCell, MergeOneRawRow } from "@/lib/catalogue/mergeone-workbook-read";
import {
  displayCents,
  displayQuantity,
  type CataloguePlan,
  type MergeOneFieldChange,
  type MergeOnePreviewRow,
  type MergeOneSheetPreview,
  type PlanSnapshot,
} from "@/lib/catalogue/mergeone-workbook-plan";

/**
 * Re-import of the Kits and Lignes de kit sheets (ouvrages of the library and their lines).
 *
 * - A kit line is the line at its « N° » in its kit: the kit's composition is rewritten as a whole by
 *   public.replace_estimate_assembly_contents (the ouvrage editor's write path), which gives the lines new IDs, so the
 *   sheet carries the kit's ID, not the line's. A line of the kit absent from the file is kept; « Retirer la ligne »
 *   = oui removes it. Sub-ouvrages (members) are kept as they are.
 * - A line naming a « Référence article » is linked to that article: its cost follows the article's reference price
 *   (database trigger), so « Coût unitaire HT » must stay empty and « Désignation » is the article's.
 * - A line without article keeps the « Coût unitaire HT » of the file (a free line).
 * - « Rôle MO » names one of the member's own labour roles. A line whose role the member cannot read is exported with
 *   an empty cell: left empty, it keeps its role.
 * - The library has no archive for ouvrages: « Archiver » = oui is an error of the line, never a deletion.
 */

export type KitSnapshotKit = {
  id: string;
  name: string;
  reference_code: string | null;
  unit: string;
  description: string | null;
  updated_at: string;
};

export type KitSnapshotItem = {
  id: string;
  assembly_id: string;
  position: number;
  cost_type: string;
  product_id: string | null;
  title: string;
  default_quantity: number | null;
  unit: string | null;
  k_fo: number;
  k_mo: number;
  h_mo: number;
  labor_role_id: string | null;
  supply_type_id: string | null;
  unit_cost_ht_cents: number;
  loss_coeff_bp: number;
  yield_value: number | null;
  yield_unit: string | null;
  source_metadata: unknown;
};

export type KitSnapshotMember = {
  id: string;
  parent_assembly_id: string;
  child_assembly_id: string;
  quantity: number;
  position: number;
};

export type KitPlanSnapshot = {
  /** The kits the file names (by ID, code or name). */
  kits: KitSnapshotKit[];
  items: KitSnapshotItem[];
  members: KitSnapshotMember[];
  /** The labour roles the member can read; the member assigns their own active ones. */
  laborRoles: Array<{ id: string; name: string; is_active: boolean; user_id: string }>;
  userId: string;
  canWrite: boolean;
  /** Articles the existing kit lines are linked to. */
  productsById: Map<string, { id: string; reference: string | null; designation: string; unit: string; unit_price_cents: number }>;
};

export type KitItemPayload = {
  title: string;
  unit: string | null;
  k_fo: number;
  k_mo: number;
  labor_role_id: string | null;
  supply_type_id: string | null;
  default_quantity: number | null;
  h_mo: number;
  position: number;
  cost_type: KitLineCostType | string;
  unit_cost_ht_cents: number;
  loss_coeff_bp: number;
  yield_value: number | null;
  yield_unit: string | null;
  source_metadata: unknown;
  product_id: string | null;
};

export type KitPayload = {
  id: string;
  is_new: boolean;
  expected_updated_at?: string;
  name: string;
  reference_code: string | null;
  unit: string;
  description: string | null;
  replace_contents: boolean;
  items: KitItemPayload[];
  members: Array<{ child_assembly_id: string; quantity: number; position: number }>;
};

export type KitPlan = { sheets: MergeOneSheetPreview[]; kits: KitPayload[] };

export type KitPlanInput = { kits?: readonly MergeOneRawRow[]; kitLines?: readonly MergeOneRawRow[] };

const column = <Key extends string>(columns: readonly MergeOneColumn<Key>[], key: Key) => columns.findIndex((entry) => entry.key === key);
const headerOf = <Key extends string>(columns: readonly MergeOneColumn<Key>[], key: Key) => columns[column(columns, key)].header;

/** The kit IDs, codes and names and the article references the file names: what the server loads. */
export function kitSheetsLookups(input: KitPlanInput) {
  const kitIds = new Set<string>();
  const kitCodes = new Set<string>();
  const kitNames = new Set<string>();
  const productReferences = new Set<string>();
  const add = (set: Set<string>, value: MergeOneRawCell, transform = (text: string) => text) => {
    const text = cellText(value);
    if (text) set.add(transform(text));
  };
  for (const line of input.kits ?? []) {
    const id = cellText(line.cells[column(KIT_COLUMNS, "id")]);
    if (isWorkbookId(id)) kitIds.add(id.toLowerCase());
    add(kitCodes, line.cells[column(KIT_COLUMNS, "code")]);
    add(kitNames, line.cells[column(KIT_COLUMNS, "name")]);
  }
  for (const line of input.kitLines ?? []) {
    const id = cellText(line.cells[column(KIT_LINE_COLUMNS, "kit_id")]);
    if (isWorkbookId(id)) kitIds.add(id.toLowerCase());
    add(kitCodes, line.cells[column(KIT_LINE_COLUMNS, "kit_code")]);
    add(productReferences, line.cells[column(KIT_LINE_COLUMNS, "product_reference")], normalizedReference);
  }
  return {
    kitIds: [...kitIds],
    kitCodes: [...kitCodes],
    kitNames: [...kitNames],
    productReferences: [...productReferences],
    hasRows: (input.kits?.length ?? 0) + (input.kitLines?.length ?? 0) > 0,
  };
}

// ---------------------------------------------------------------------------------------------------------------

class Cells<Key extends string> {
  readonly errors: string[] = [];
  constructor(private readonly columns: readonly MergeOneColumn<Key>[], private readonly cells: readonly MergeOneRawCell[]) {}

  raw(key: Key) {
    return this.cells[column(this.columns, key)] ?? null;
  }

  header(key: Key) {
    return headerOf(this.columns, key);
  }

  text(key: Key, max: number) {
    const value = cellText(this.raw(key));
    if (value.length > max) {
      this.errors.push(`« ${this.header(key)} » dépasse ${max} caractères.`);
      return null;
    }
    return value || null;
  }

  required(key: Key, max: number) {
    const value = this.text(key, max);
    if (value === null && cellText(this.raw(key)).length <= max) this.errors.push(`« ${this.header(key)} » est obligatoire.`);
    return value;
  }

  number(key: Key, decimals: number, { min = 0, max = 999_999_999 }: { min?: number; max?: number } = {}) {
    const parsed = parseWorkbookNumber(this.raw(key), decimals);
    if (!parsed.ok) {
      this.errors.push(`« ${this.header(key)} » n’est pas un nombre à ${decimals} décimales au plus.`);
      return null;
    }
    if (parsed.value !== null && (parsed.value < min || parsed.value > max)) {
      this.errors.push(`« ${this.header(key)} » doit être compris entre ${displayQuantity(min)} et ${displayQuantity(max)}.`);
      return null;
    }
    return parsed.value;
  }

  yesNo(key: Key) {
    const parsed = parseYesNo(this.raw(key));
    if (!parsed.ok) {
      this.errors.push(`« ${this.header(key)} » attend « oui » ou « non ».`);
      return false;
    }
    return parsed.value ?? false;
  }
}

function diff(fields: Array<{ header: string; before: string; after: string }>): MergeOneFieldChange[] {
  return fields.filter((field) => field.before !== field.after).map((field) => ({ field: field.header, before: field.before, after: field.after }));
}

function preview(sheet: MergeOneDataSheetKey, rows: MergeOnePreviewRow[], unchanged: number): MergeOneSheetPreview {
  return {
    sheet,
    name: MERGEONE_SHEETS[sheet],
    counts: {
      created: rows.filter((row) => row.status === "create").length,
      updated: rows.filter((row) => row.status === "update").length,
      unchanged,
      errors: rows.filter((row) => row.status === "error").length,
    },
    rows,
  };
}

const NOT_IN_COMPANY = "Cet ID MergeOne n’existe pas dans votre entreprise : rien n’est écrit pour cette ligne.";
const LINE_TYPE_BY_LABEL = new Map(Object.entries(KIT_LINE_TYPES).map(([costType, label]) => [workbookKey(label), costType as KitLineCostType]));
const lineTypeLabel = (costType: string) => KIT_LINE_TYPES[costType as KitLineCostType] ?? costType;

/** A kit of the file after its header line: where its lines go, and what it is written as. */
type KitTarget = {
  key: string;
  id: string;
  label: string;
  existing: KitSnapshotKit | null;
  header: { name: string; reference_code: string | null; unit: string; description: string | null };
  headerChanged: boolean;
  inError: boolean;
  sheetRow: number | null;
};

/**
 * A K FO the file sets is the office's coefficient (`k_fo_manual`), as in the ouvrage editor: otherwise an estimate
 * would replace it with the family's coefficient at insertion. A K FO left as exported, or an empty cell, keeps the
 * line's flag as it was.
 */
function kitLineMetadata(current: { k_fo: number | string; source_metadata: unknown } | null | undefined, kFo: number | null): unknown {
  const stored = current?.source_metadata;
  const record = stored && typeof stored === "object" && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {};
  const changed = kFo !== null && (!current || Number(current.k_fo) !== kFo);
  return changed ? { ...record, k_fo_manual: true } : stored ?? {};
}

export function planKitSheets(
  input: KitPlanInput,
  snapshot: KitPlanSnapshot,
  catalogue: CataloguePlan,
  catalogueSnapshot: PlanSnapshot,
  newId: () => string,
): KitPlan {
  const sheets: MergeOneSheetPreview[] = [];
  const kitsById = new Map(snapshot.kits.map((kit) => [kit.id, kit]));
  const kitsByCode = new Map<string, KitSnapshotKit[]>();
  for (const kit of snapshot.kits) {
    if (!kit.reference_code) continue;
    const key = workbookKey(kit.reference_code);
    kitsByCode.set(key, [...(kitsByCode.get(key) ?? []), kit]);
  }
  const kitsByName = new Map(snapshot.kits.map((kit) => [kit.name, kit]));
  const targets = new Map<string, KitTarget>();
  const targetsByCode = new Map<string, KitTarget>();

  // ---- Kits sheet ----------------------------------------------------------------------------------------------
  if (input.kits) {
    const rows: MergeOnePreviewRow[] = [];
    let unchanged = 0;
    const seenNames = new Map<string, number>();
    const seenIds = new Map<string, number>();
    for (const line of input.kits) {
      const read = new Cells<KitColumnKey>(KIT_COLUMNS, line.cells);
      const idText = cellText(read.raw("id"));
      const code = read.text("code", 100);
      const name = read.required("name", 255);
      const description = read.text("description", 2000);
      const archived = read.yesNo("archived");
      const errors = read.errors;
      const label = code ?? name ?? `Ligne ${line.row}`;

      if (archived) errors.push("Les ouvrages ne s’archivent pas encore : laissez « Archiver » à « non ». Rien n’est supprimé.");
      if (!snapshot.canWrite) errors.push("Vous ne pouvez pas modifier la bibliothèque d’ouvrages.");

      let existing: KitSnapshotKit | null = null;
      if (idText) {
        if (!isWorkbookId(idText)) errors.push(`« ${read.header("id")} » n’est pas un identifiant MergeOne : laissez-la vide pour une création.`);
        else {
          existing = kitsById.get(idText.toLowerCase()) ?? null;
          if (!existing) errors.push(NOT_IN_COMPANY);
        }
      } else if (code) {
        const matches = kitsByCode.get(workbookKey(code)) ?? [];
        if (matches.length > 1) errors.push(`Plusieurs ouvrages portent le code « ${code} » : renseignez l’ID MergeOne de celui à modifier.`);
        existing = matches.length === 1 ? matches[0] : null;
      }
      const unit = existing?.unit === "" ? read.text("unit", 50) : read.required("unit", 50);
      if (existing) {
        const earlier = seenIds.get(existing.id);
        if (earlier !== undefined) errors.push(`Cet ouvrage figure déjà ligne ${earlier}.`);
        else seenIds.set(existing.id, line.row);
      }
      if (name) {
        const earlier = seenNames.get(name);
        const holder = kitsByName.get(name);
        if (earlier !== undefined) errors.push(`La désignation « ${name} » figure déjà ligne ${earlier} : chaque ouvrage a sa propre désignation.`);
        else if (holder && holder.id !== existing?.id) {
          // A name another kit of this file gives up is free only once that rename is saved: the library refuses two
          // kits of the same name at any moment of the import, so the reuse waits for the next file.
          const renamed = (input.kits ?? []).some((other) =>
            cellText(other.cells[column(KIT_COLUMNS, "id")]).toLowerCase() === holder.id &&
            cellText(other.cells[column(KIT_COLUMNS, "name")]) !== name);
          errors.push(renamed
            ? `« ${name} » est encore le nom d’un ouvrage que ce fichier renomme : importez d’abord le renommage, puis ce nom dans un second fichier.`
            : `Un autre ouvrage s’appelle déjà « ${name} ».`);
        }
        seenNames.set(name, line.row);
      }
      if (code && !existing) {
        const earlierTarget = targetsByCode.get(workbookKey(code));
        if (earlierTarget) errors.push(`Le code « ${code} » figure déjà ligne ${earlierTarget.sheetRow}.`);
      }

      const header = { name: name ?? "", reference_code: code, unit: unit ?? "", description };
      const changes = existing ? diff([
        { header: read.header("code"), before: existing.reference_code ?? "", after: code ?? "" },
        { header: read.header("name"), before: existing.name, after: name ?? "" },
        { header: read.header("unit"), before: existing.unit, after: unit ?? "" },
        { header: read.header("description"), before: existing.description ?? "", after: description ?? "" },
      ]) : [];
      const inError = errors.length > 0;
      const target: KitTarget = {
        key: existing ? `id:${existing.id}` : `row:${line.row}`,
        id: existing?.id ?? newId(),
        label,
        existing,
        header,
        headerChanged: changes.length > 0,
        inError,
        sheetRow: line.row,
      };
      targets.set(target.key, target);
      if (code) targetsByCode.set(workbookKey(code), target);
      if (existing?.reference_code && !targetsByCode.has(workbookKey(existing.reference_code))) {
        targetsByCode.set(workbookKey(existing.reference_code), target);
      }

      if (inError) rows.push({ row: line.row, label, status: "error", changes, errors, notes: [] });
      else if (!existing) rows.push({ row: line.row, label, status: "create", changes: [], errors: [], notes: [] });
      else if (changes.length > 0) rows.push({ row: line.row, label, status: "update", changes, errors: [], notes: [] });
      else unchanged += 1;
    }
    sheets.push(preview("kits", rows, unchanged));
  }

  // ---- Lignes de kit sheet ---------------------------------------------------------------------------------------
  type LineChange = { position: number; remove: boolean; item: KitItemPayload | null; row: number };
  const lineChanges = new Map<string, LineChange[]>();
  const lineRowsInError = new Set<string>();
  const itemsByKit = new Map<string, KitSnapshotItem[]>();
  for (const item of snapshot.items) itemsByKit.set(item.assembly_id, [...(itemsByKit.get(item.assembly_id) ?? []), item]);
  const membersByKit = new Map<string, KitSnapshotMember[]>();
  for (const member of snapshot.members) membersByKit.set(member.parent_assembly_id, [...(membersByKit.get(member.parent_assembly_id) ?? []), member]);
  const productsByReference = new Map(catalogueSnapshot.products.flatMap((product) =>
    product.reference ? [[normalizedReference(product.reference), product] as const] : []));
  const roleNames = new Map(snapshot.laborRoles.map((role) => [role.id, role.name]));
  const ownRolesByName = new Map<string, { id: string; name: string } | null>();
  for (const role of snapshot.laborRoles.filter((entry) => entry.user_id === snapshot.userId && entry.is_active)) {
    const key = workbookKey(role.name);
    ownRolesByName.set(key, ownRolesByName.has(key) ? null : role);
  }
  const lineRows: MergeOnePreviewRow[] = [];
  let unchangedLines = 0;

  if (input.kitLines) {
    const seenLines = new Map<string, number>();
    for (const line of input.kitLines) {
      const read = new Cells<KitLineColumnKey>(KIT_LINE_COLUMNS, line.cells);
      const kitIdText = cellText(read.raw("kit_id"));
      const kitCode = read.text("kit_code", 100);
      const position = read.number("position", 0, { min: 1, max: 2_147_483_647 });
      const lineTypeText = read.text("line_type", 50);
      const productReference = read.text("product_reference", 255);
      const titleText = read.text("title", 500);
      const quantity = read.number("quantity", 3);
      const unit = read.text("unit", 50);
      const kFo = read.number("k_fo", 6, { max: 999_999_999.999999 });
      const hMo = read.number("h_mo", 3);
      const roleText = read.text("labor_role", 255);
      const unitCostParsed = parseWorkbookCents(read.raw("unit_cost"));
      const remove = read.yesNo("remove");
      const errors = read.errors;

      // The kit: its ID, or its code (a kit of the Kits sheet, or one of the library).
      let target: KitTarget | undefined;
      let existingKit: KitSnapshotKit | null = null;
      if (kitIdText) {
        if (!isWorkbookId(kitIdText)) errors.push(`« ${read.header("kit_id")} » n’est pas un identifiant MergeOne.`);
        else {
          existingKit = kitsById.get(kitIdText.toLowerCase()) ?? null;
          if (!existingKit) errors.push(NOT_IN_COMPANY);
          else target = targets.get(`id:${existingKit.id}`);
        }
      } else if (kitCode) {
        target = targetsByCode.get(workbookKey(kitCode));
        if (!target) {
          const matches = kitsByCode.get(workbookKey(kitCode)) ?? [];
          if (matches.length > 1) errors.push(`Plusieurs ouvrages portent le code « ${kitCode} » : renseignez l’ID kit MergeOne.`);
          else if (matches.length === 1) existingKit = matches[0];
          else errors.push(`Ouvrage inconnu : « ${kitCode} ». Ajoutez-le dans l’onglet Kits.`);
        } else existingKit = target.existing;
      } else errors.push(`Renseignez « ${read.header("kit_code")} » ou laissez l’ID kit de l’export.`);
      if (target?.inError) errors.push("L’ouvrage de cette ligne est en erreur dans l’onglet Kits.");
      if (existingKit && !target) {
        target = {
          key: `id:${existingKit.id}`, id: existingKit.id, label: existingKit.reference_code ?? existingKit.name, existing: existingKit,
          header: { name: existingKit.name, reference_code: existingKit.reference_code, unit: existingKit.unit, description: existingKit.description },
          headerChanged: false, inError: false, sheetRow: null,
        };
        targets.set(target.key, target);
      }
      if (!snapshot.canWrite) errors.push("Vous ne pouvez pas modifier la bibliothèque d’ouvrages.");

      const label = `${target?.label ?? kitCode ?? "?"} · n° ${position ?? "?"}`;
      if (cellText(read.raw("position")) === "" && position === null) errors.push(`« ${read.header("position")} » est obligatoire.`);
      if (target && position !== null) {
        const key = `${target.key}#${position}`;
        const earlier = seenLines.get(key);
        if (earlier !== undefined) errors.push(`La ligne n° ${position} de cet ouvrage figure déjà ligne ${earlier}.`);
        else seenLines.set(key, line.row);
      }

      const current = target?.existing && position !== null
        ? (itemsByKit.get(target.existing.id) ?? []).find((item) => item.position === position) ?? null
        : null;
      const member = target?.existing && position !== null
        ? (membersByKit.get(target.existing.id) ?? []).find((entry) => entry.position === position) ?? null
        : null;
      if (member) errors.push(`Le n° ${position} est celui d’un sous-ouvrage, qui ne se modifie pas par le classeur : choisissez un autre numéro.`);

      const fail = () => {
        lineRows.push({ row: line.row, label, status: "error", changes: [], errors, notes: [] });
        if (target) lineRowsInError.add(target.key);
      };
      if (errors.length > 0 || !target || position === null) {
        fail();
        continue;
      }

      if (remove) {
        if (!current) {
          errors.push("Cette ligne n’existe pas dans l’ouvrage : rien à retirer.");
          fail();
          continue;
        }
        lineChanges.set(target.key, [...(lineChanges.get(target.key) ?? []), { position, remove: true, item: null, row: line.row }]);
        lineRows.push({ row: line.row, label, status: "update", errors: [], notes: [],
          changes: [{ field: read.header("remove"), before: NO, after: YES }] });
        continue;
      }

      // Type, article, cost.
      const costType = lineTypeText ? LINE_TYPE_BY_LABEL.get(workbookKey(lineTypeText)) : current?.cost_type as KitLineCostType | undefined;
      if (lineTypeText && !costType) errors.push(`« ${read.header("line_type")} » attend : ${Object.values(KIT_LINE_TYPES).join(", ")}.`);
      if (!lineTypeText) errors.push(`« ${read.header("line_type")} » est obligatoire.`);
      const currentProduct = current?.product_id ? snapshot.productsById.get(current.product_id) : undefined;
      let product: { id: string; designation: string; unit_price_cents: number; supply_type_id: string | null } | null = null;
      if (productReference) {
        const key = normalizedReference(productReference);
        const inFile = catalogue.articleIdsByReference.get(key);
        const stored = productsByReference.get(key);
        if (inFile?.inError) errors.push("L’article de cette ligne est en erreur dans l’onglet Articles.");
        else if (inFile || stored) {
          product = {
            id: inFile?.id ?? stored!.id,
            designation: inFile?.designation ?? stored?.designation ?? productReference,
            unit_price_cents: inFile?.unit_price_cents ?? stored?.unit_price_cents ?? 0,
            supply_type_id: inFile ? inFile.supply_type_id : stored?.supply_type_id ?? null,
          };
        } else errors.push(`Article inconnu : « ${productReference} ». Ajoutez-le dans l’onglet Articles.`);
        if (costType === "labor") errors.push("Une ligne de main-d’œuvre ne se lie pas à un article : videz « Référence article ».");
      } else if (currentProduct && !currentProduct.reference?.trim() && costType !== "labor" && unitCostParsed.ok && unitCostParsed.value === null) {
        // A linked article without a reference exports both the reference and the free-line cost as empty cells.
        // The line keeps its article, so it keeps its own family too.
        product = { ...currentProduct, supply_type_id: null };
      }
      if (!unitCostParsed.ok) errors.push(`« ${read.header("unit_cost")} » n’est pas un montant en euros à deux décimales au plus (ex. 1,90).`);
      const unitCost = unitCostParsed.ok ? unitCostParsed.value : null;
      if (unitCost !== null && unitCost < 0) errors.push(`« ${read.header("unit_cost")} » ne peut pas être négatif.`);
      if (productReference && unitCost !== null) {
        errors.push("Le coût d’une ligne liée à un article est son prix de référence : videz « Coût unitaire HT ».");
      }
      if (!productReference && !product && !titleText) errors.push(`« ${read.header("title")} » est obligatoire pour une ligne sans article.`);
      if (!current && quantity === null && cellText(read.raw("quantity")) === "") {
        errors.push(`« ${read.header("quantity")} » est obligatoire.`);
      }

      // The role: the line's own role while the cell still names it (a colleague's role the export wrote keeps its
      // rate), else one of the member's own; an empty cell keeps a role the member cannot read.
      let roleId: string | null = null;
      const currentRoleName = current?.labor_role_id ? roleNames.get(current.labor_role_id) : undefined;
      if (roleText && current?.labor_role_id && currentRoleName !== undefined && workbookKey(currentRoleName) === workbookKey(roleText)) {
        roleId = current.labor_role_id;
      } else if (roleText) {
        const role = ownRolesByName.get(workbookKey(roleText));
        if (role === undefined) errors.push(`Rôle MO inconnu : « ${roleText} ». Choisissez un de vos rôles de l’onglet Listes.`);
        else if (role === null) errors.push(`Plusieurs de vos rôles s’appellent « ${roleText} ».`);
        else roleId = role.id;
      } else if (current?.labor_role_id && !roleNames.has(current.labor_role_id)) {
        roleId = current.labor_role_id;
      }

      if (errors.length > 0 || !costType) {
        fail();
        continue;
      }

      const sameArticle = Boolean(product && current?.product_id === product.id);
      const title = product ? (sameArticle && current ? current.title : product.designation) : titleText!;
      const item: KitItemPayload = {
        title,
        unit,
        k_fo: kFo ?? 1,
        k_mo: current?.k_mo ?? 1,
        labor_role_id: roleId,
        // A line newly linked to an article takes its family, which sets its K FO in an estimate; a line that keeps
        // its article keeps its own.
        supply_type_id: product && !sameArticle ? product.supply_type_id ?? current?.supply_type_id ?? null : current?.supply_type_id ?? null,
        default_quantity: quantity,
        h_mo: hMo ?? 0,
        position,
        cost_type: costType,
        // A linked line's cost is set from its article by the database; sent as the article's for the preview's sake.
        unit_cost_ht_cents: product ? product.unit_price_cents : unitCost ?? 0,
        loss_coeff_bp: current?.loss_coeff_bp ?? 0,
        yield_value: current?.yield_value ?? null,
        yield_unit: current?.yield_unit ?? null,
        source_metadata: kitLineMetadata(current, kFo),
        product_id: product?.id ?? null,
      };

      if (!current) {
        lineChanges.set(target.key, [...(lineChanges.get(target.key) ?? []), { position, remove: false, item, row: line.row }]);
        lineRows.push({ row: line.row, label, status: "create", changes: [], errors: [], notes: [] });
        continue;
      }

      const currentRole = current.labor_role_id ? roleNames.get(current.labor_role_id) ?? "" : "";
      const changes = diff([
        { header: read.header("line_type"), before: lineTypeLabel(current.cost_type), after: lineTypeLabel(costType) },
        { header: read.header("product_reference"), before: currentProduct?.reference?.trim() ?? "", after: productReference ?? "" },
        { header: read.header("title"), before: current.title, after: title },
        { header: read.header("quantity"), before: displayQuantity(current.default_quantity === null ? null : Number(current.default_quantity)), after: displayQuantity(quantity) },
        { header: read.header("unit"), before: current.unit ?? "", after: unit ?? "" },
        { header: read.header("k_fo"), before: displayQuantity(Number(current.k_fo)), after: displayQuantity(kFo ?? 1) },
        { header: read.header("h_mo"), before: displayQuantity(Number(current.h_mo)), after: displayQuantity(hMo ?? 0) },
        { header: read.header("labor_role"), before: currentRole, after: roleId ? roleNames.get(roleId) ?? "" : "" },
        { header: read.header("unit_cost"), before: current.product_id ? "" : displayCents(current.unit_cost_ht_cents), after: product ? "" : displayCents(unitCost ?? 0) },
      ]);
      if (changes.length === 0) {
        unchangedLines += 1;
        continue;
      }
      lineChanges.set(target.key, [...(lineChanges.get(target.key) ?? []), { position, remove: false, item, row: line.row }]);
      lineRows.push({ row: line.row, label, status: "update", changes, errors: [], notes: [] });
    }
  }

  // ---- Compositions ------------------------------------------------------------------------------------------------
  const kits: KitPayload[] = [];
  const kitRowErrors = (target: KitTarget, message: string, lineRow = 0) => {
    if (target.sheetRow !== null) {
      const kitSheet = sheets.find((sheet) => sheet.sheet === "kits");
      const row = kitSheet?.rows.find((entry) => entry.row === target.sheetRow);
      if (kitSheet && row) {
        if (row.status !== "error") {
          row.status = "error";
          row.errors = [message];
        } else row.errors.push(message);
      } else if (kitSheet) {
        kitSheet.rows.push({ row: target.sheetRow, label: target.label, status: "error", changes: [], errors: [message], notes: [] });
        kitSheet.rows.sort((left, right) => left.row - right.row);
        kitSheet.counts.unchanged -= 1;
      }
      if (kitSheet) {
        kitSheet.counts.errors = kitSheet.rows.filter((entry) => entry.status === "error").length;
        kitSheet.counts.created = kitSheet.rows.filter((entry) => entry.status === "create").length;
        kitSheet.counts.updated = kitSheet.rows.filter((entry) => entry.status === "update").length;
      }
    } else {
      lineRows.push({ row: lineRow, label: target.label, status: "error", changes: [], errors: [message], notes: [] });
      lineRows.sort((left, right) => left.row - right.row);
    }
  };

  for (const target of targets.values()) {
    if (target.inError) continue;
    const changes = lineChanges.get(target.key) ?? [];
    const contentsChanged = changes.length > 0 && !lineRowsInError.has(target.key);
    if (!target.existing && changes.length === 0 && !lineRowsInError.has(target.key)) {
      kitRowErrors(target, "Un nouvel ouvrage a besoin d’au moins une ligne dans « Lignes de kit ».");
      continue;
    }
    if (!contentsChanged && !target.headerChanged && target.existing) continue;
    if (lineRowsInError.has(target.key)) continue;

    const existingItems = target.existing ? itemsByKit.get(target.existing.id) ?? [] : [];
    const members = target.existing ? membersByKit.get(target.existing.id) ?? [] : [];
    let items: KitItemPayload[] = existingItems.map((item) => ({
      title: item.title, unit: item.unit, k_fo: Number(item.k_fo), k_mo: Number(item.k_mo), labor_role_id: item.labor_role_id,
      supply_type_id: item.supply_type_id, default_quantity: item.default_quantity === null ? null : Number(item.default_quantity),
      h_mo: Number(item.h_mo), position: item.position, cost_type: item.cost_type, unit_cost_ht_cents: item.unit_cost_ht_cents,
      loss_coeff_bp: item.loss_coeff_bp, yield_value: item.yield_value === null ? null : Number(item.yield_value),
      yield_unit: item.yield_unit, source_metadata: item.source_metadata ?? {}, product_id: item.product_id,
    }));
    for (const change of changes) {
      items = items.filter((item) => item.position !== change.position);
      if (change.item) items.push(change.item);
    }
    items.sort((left, right) => left.position - right.position);
    if (contentsChanged) {
      if (items.length > MERGEONE_WORKBOOK_MAX_KIT_LINES) {
        kitRowErrors(target, `L’ouvrage aurait ${items.length} lignes : ${MERGEONE_WORKBOOK_MAX_KIT_LINES} au plus.`, changes[0]?.row);
        continue;
      }
      if (items.length + members.length === 0) {
        kitRowErrors(target, "L’ouvrage n’aurait plus aucune ligne : gardez-en au moins une.", changes[0]?.row);
        continue;
      }
    }
    kits.push({
      id: target.id,
      is_new: !target.existing,
      ...(target.existing ? { expected_updated_at: target.existing.updated_at } : {}),
      ...target.header,
      replace_contents: contentsChanged || !target.existing,
      items: contentsChanged || !target.existing ? items : [],
      members: contentsChanged ? members.map((member) => ({
        child_assembly_id: member.child_assembly_id, quantity: Number(member.quantity), position: member.position,
      })) : [],
    });
  }

  if (input.kitLines) sheets.push(preview("kitLines", lineRows, unchangedLines));
  return { sheets, kits };
}
