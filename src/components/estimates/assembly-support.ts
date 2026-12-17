import { laborHoursForQuantity } from "@/lib/estimates/assembly-article-link";
import { metadataRecord, readFiniteNumber, withoutLineHoursPerUnit, type AssemblyDraftItem, type AssemblyDraftMember } from "./assembly-editor-draft";

export type Layout = { spacing: number; tubes: number; insulated: number };
export type SupportRows = {
  lined?: AssemblyDraftItem;
  insulated?: AssemblyDraftItem;
  point: AssemblyDraftMember;
};

// Quantities are stored to three decimals. Round each share only after splitting the run.
export function supportQuantities({ spacing, tubes, insulated }: Layout) {
  if (!Number.isFinite(spacing) || spacing <= 0 || !Number.isSafeInteger(tubes) || tubes < 1 ||
    !Number.isFinite(insulated) || insulated < 0 || insulated > 100) return null;
  const mm = Math.round(spacing * 1000);
  const share = Math.round(insulated * 1000);
  if (mm / 1000 !== spacing || share / 1000 !== insulated) return null;
  const lined = Math.round((100000 - share) * 10 / mm) / 1000;
  const cold = Math.round(share * 10 / mm) / 1000;
  const point = Math.round(1000000 / (mm * tubes)) / 1000;
  if (!point ||
    (!lined && insulated < 100) || (!cold && insulated > 0)) return null;
  return { lined, insulated: cold, point };
}

export function manualTimeInexact(item: AssemblyDraftItem | undefined, quantity: number) {
  if (!item || !quantity || item.laborHoursPerUnit !== null) return false;
  const hours = readFiniteNumber(item.laborHours, 0);
  return (Math.round(hours * 1000) * 10000) % Math.round(quantity * 1000) !== 0;
}

export function savedSupport(item: AssemblyDraftItem) {
  const data = metadataRecord(metadataRecord(item.sourceMetadata).support_layout);
  if (data.version !== 1 || data.article_id !== item.productId || !item.productId ||
    (data.kind !== "lined" && data.kind !== "insulated") || typeof data.child_id !== "string" ||
    typeof data.spacing_m !== "number" || typeof data.tubes !== "number" ||
    typeof data.insulated_percent !== "number") return null;
  const layout = { spacing: data.spacing_m, tubes: data.tubes, insulated: data.insulated_percent };
  return supportQuantities(layout) ? { kind: data.kind, child: data.child_id, layout } : null;
}

function summary({ spacing, tubes, insulated }: Layout) {
  return `Entraxe ${String(spacing).replace(".", ",")} m · ${tubes} tube${tubes > 1 ? "s" : ""} par support · ${String(insulated).replace(".", ",")} % de colliers isolés.`;
}

export function applySupport(
  items: AssemblyDraftItem[], members: AssemblyDraftMember[], description: string, rows: SupportRows, layout: Layout
) {
  const q = supportQuantities(layout);
  if (!q || !rows.point.childAssemblyId || !members.includes(rows.point) ||
    (q.lined && !rows.lined) || (q.insulated && !rows.insulated) ||
    (rows.lined && rows.insulated && rows.lined.productId === rows.insulated.productId) ||
    [rows.lined, rows.insulated].some(row => row && (!row.productId || !items.includes(row)))) return null;
  const previous = items.map(savedSupport).find(Boolean);
  const oldLabel = previous && summary(previous.layout);
  return {
    // Only replace our own leading text. Never replace a custom description.
    description: oldLabel && description.startsWith(oldLabel)
      ? summary(layout) + description.slice(oldLabel.length) : description,
    members: members.map(m => m === rows.point ? { ...m, quantity: String(q.point) } : m),
    items: items.flatMap(item => {
      const kind = item === rows.lined ? "lined" : item === rows.insulated ? "insulated" : null;
      if (!kind) {
        const metadata = { ...metadataRecord(item.sourceMetadata) };
        if (metadataRecord(metadata.support_layout).version !== 1) return [item];
        delete metadata.support_layout;
        return [{ ...item, sourceMetadata: metadata }];
      }
      const quantity = q[kind];
      // Zero quantities block sign-off. The user explicitly chooses removal in the preview.
      if (!quantity) return [];
      const support_layout = {
        version: 1, kind, article_id: item.productId, child_id: rows.point.childAssemblyId,
        spacing_m: layout.spacing, tubes: layout.tubes, insulated_percent: layout.insulated,
      };
      return [{
        ...item,
        defaultQuantity: String(quantity),
        laborHours: item.laborHoursPerUnit === null ? item.laborHours :
          String(laborHoursForQuantity(item.laborHoursPerUnit, quantity).hours),
        sourceMetadata: {
          ...metadataRecord(item.laborHoursPerUnit === null ? withoutLineHoursPerUnit(item.sourceMetadata) : item.sourceMetadata),
          support_layout,
        },
      }];
    }),
  };
}
