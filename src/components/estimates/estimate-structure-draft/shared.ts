import type { TreeFilterKey } from "@/lib/estimates/estimate-structure-draft";

export const WIZARD_STEPS = [
  { step: 1, label: "Sources" },
  { step: 2, label: "Sélection" },
  { step: 3, label: "Application" },
] as const;

export type WizardStep = 1 | 2 | 3 | 4;

export const TREE_FILTER_CHIPS: Array<{ key: TreeFilterKey; label: string }> = [
  { key: "create", label: "Nouveau" },
  { key: "merge", label: "Fusion" },
  { key: "skip", label: "Ignoré" },
  { key: "low_confidence", label: "Confiance faible" },
  { key: "duplicate", label: "Doublons" },
];
