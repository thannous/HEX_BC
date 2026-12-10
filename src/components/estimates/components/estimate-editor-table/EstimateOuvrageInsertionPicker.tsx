"use client";

import dynamic from "next/dynamic";
import { resolveActiveLineBreadcrumb } from "@/components/estimates/grid/EstimateGridActiveRow";
import { fetchAssemblyPriceOptions } from "@/lib/estimates/assemblies-client";
import type { EditorEstimateItem } from "@/lib/estimates/editor-items";
import type { KitPriceChoice } from "@/lib/estimates/kit-price-sources";

const AssemblyPicker = dynamic(() => import("@/components/estimates/AssemblyPicker").then(module => module.AssemblyPicker));
type Props = {
  versionId: string;
  isReadOnly: boolean; anchorItemId: string | null; items: ReadonlyMap<string, EditorEstimateItem>;
  onClose: () => void;
  onInsert: (assemblyId: string, afterItemId: string | null, priceChoices?: KitPriceChoice[]) => Promise<boolean | void>;
};

/** The captured insertion anchor survives focus changes while the picker is open. */
export function EstimateOuvrageInsertionPicker({ versionId, isReadOnly, anchorItemId, items, onClose, onInsert }: Props) {
  const label = anchorItemId
    ? `${resolveActiveLineBreadcrumb(anchorItemId, items, items) ?? "Chiffrage"} — après « ${items.get(anchorItemId)?.title ?? "la ligne sélectionnée"} »`
    : "à la fin du devis";
  return <AssemblyPicker isOpen isReadOnly={isReadOnly} anchorItemId={anchorItemId}
    anchorLabel={label} onClose={onClose} onInsert={(id, priceChoices) => onInsert(id, anchorItemId, priceChoices)}
    loadPriceOptions={(assemblyIds) => fetchAssemblyPriceOptions(versionId, assemblyIds)} />;
}
