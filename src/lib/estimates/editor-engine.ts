/**
 * Lot 2, sous-lot 2.6 - aiguillage moteur de l'éditeur (conception §9 : aiguillage exhaustif,
 * `assertNever`). Les fichiers saturés de l'éditeur (`useEstimateEditorState.ts`,
 * `useEstimateEditorSyncController.ts`) délèguent ici chaque choix qui dépend du moteur : une v1
 * garde exactement son chemin historique (mêmes appels, mêmes arguments), une v3 n'est jamais
 * relue par le moteur historique ni normalisée selon les règles historiques.
 */
import {
  computeInitialDiscountCents,
  computeStoredDiscountCents,
  normalizeDraftItems,
  type EstimateItemRecord,
} from "@/lib/estimate-calculations";
import { resolveEstimateEngineVersion } from "@/lib/estimates/calc-engine-version";
import {
  assertNever,
  type CalcEngineVersion,
  type EstimateEngineVersion,
  requireHistoricalEngine,
  usesSaleCoefficients,
} from "@/lib/estimates/engine/capabilities";
import type { EditorEstimateItem, EstimateItemUpdatePayload } from "@/lib/estimates/editor-items";
import type { EstimateSettingsState } from "@/lib/estimates/editor-settings-state";
import type { EstimateV3Breakdown } from "@/lib/estimates/engine-v3";
import type { MarginTier } from "@/lib/estimates/margin-tiers";
import { applyEstimateV3PreviewToItems, indexEstimateV3Lines, toEstimateV3ItemWrite } from "@/lib/estimates/v3-editor";

type EngineVersionSource = { calc_engine_version?: number | null } | null | undefined;
type DraftNormalizationInput<T extends EstimateItemRecord> = Omit<Parameters<typeof normalizeDraftItems<T>>[0], "calcEngineVersion" | "marginTiers" | "vatReverseCharge"> & {
  version: Parameters<typeof normalizeDraftItems<T>>[0]["version"] & { status?: string | null };
  /** The editor prices a tiered draft at its applied tier, and a reverse-charge draft without line tax, as the server does. */
  marginTiers: MarginTier[];
  vatReverseCharge: boolean;
};

/** Moteur de la version ouverte : 1, 2 ou 3 ; au-delà, refus nommé (jamais relu comme une v1). */
export function resolveEditorEngine(version: EngineVersionSource): EstimateEngineVersion {
  return resolveEstimateEngineVersion(version);
}

/**
 * Moteur de la version ouverte et contexte pour les calculs historiques.
 * L'éditeur du moteur 3 utilise son propre aperçu.
 */
export function resolveEditorEngineContext(version: EngineVersionSource): {
  engine: EstimateEngineVersion;
  isV3: boolean;
  historical: CalcEngineVersion;
} {
  const engine = resolveEditorEngine(version);
  if (usesSaleCoefficients(engine)) return { engine, isV3: true, historical: 1 };
  return { engine, isV3: false, historical: requireHistoricalEngine(engine) };
}

/**
 * Une écriture de structure acquittée sans totaux (création, ordre) laisse à un éditeur v1 son pied à
 * réenregistrer. Une v3 n'a aucun total client à écrire (`persistedTotals` nul) : le serveur a recalculé et stocké
 * ses totaux dans la même transaction (2.5, D12). Sans cet aiguillage, l'annulation d'une suppression affichait
 * « Les totaux n'ont pas pu être sauvegardés » le temps de sa remise en ordre, la grille sautait, puis l'état
 * restait « En attente » jusqu'à l'autosauvegarde de 60 s, qui n'envoyait rien
 * (docs/testing/v3e05-click-intercepted.md).
 */
export function writesEditorTotals(version: EngineVersionSource): boolean {
  const engine = resolveEditorEngine(version);
  switch (engine) {
    case 1:
      return true;
    case 3:
      return false;
    default:
      return assertNever(engine);
  }
}

/** Charge de ligne envoyée par la sauvegarde groupée : une v3 n'envoie ni heures totales ni projection. */
export function toEngineItemWrite(payload: EstimateItemUpdatePayload, version: EngineVersionSource): EstimateItemUpdatePayload {
  const engine = resolveEditorEngine(version);
  switch (engine) {
    case 1:
      return payload;
    case 3:
      return toEstimateV3ItemWrite(payload);
    default:
      return assertNever(engine);
  }
}

/** Normalisation d'un brouillon relu : chemin historique pour une v1, lignes telles quelles en v3. */
export function normalizeEditorDraftItems<T extends EstimateItemRecord>(input: DraftNormalizationInput<T>): T[] {
  if (input.version.status !== "draft") return input.items;
  const engine = resolveEditorEngine(input.version);
  if (usesSaleCoefficients(engine)) return input.items;
  return normalizeDraftItems({ ...input, calcEngineVersion: requireHistoricalEngine(engine) });
}

/** Remise initiale des réglages v1 ; sans objet en v3, dont la remise est une intention (D6). */
export function resolveEditorInitialDiscountCents(input: {
  version: Parameters<typeof computeInitialDiscountCents>[0] & { status?: string | null; calc_engine_version?: number | null };
  items: EstimateItemRecord[];
  rateById: Map<string, number>;
  rateAtelierById: Map<string, number>;
  rateChantierById: Map<string, number>;
  isLaborSplitEnabled: boolean;
  marginTiers: MarginTier[];
}): number {
  const engine = resolveEditorEngine(input.version);
  if (usesSaleCoefficients(engine)) return 0;
  const calcEngineVersion = requireHistoricalEngine(engine);
  if (input.version.status === "draft") {
    return computeInitialDiscountCents(input.version, input.items, input.rateById, input.isLaborSplitEnabled,
      input.rateAtelierById, input.rateChantierById);
  }
  switch (calcEngineVersion) {
    case 1:
      return computeStoredDiscountCents(input.version, input.items);

    default:
      return assertNever(calcEngineVersion);
  }
}

/** The margin multiplier the settings drawer shows as stored for the open version, by its engine. */
export function resolveEditorStoredMarginMultiplier({
  isV3,
  settings,
}: {
  isV3: boolean;
  settings: EstimateSettingsState | null;
}) {
  return isV3 ? undefined : settings?.margin_multiplier;
}

/**
 * Lignes lues par les contrôles qualité (« Temps MO manquant », nature de ligne) : en v3, avec les heures que le
 * moteur dérive (Q × h/u) ; l'état de l'éditeur garde le `h_mo` relu, périmé dès qu'une saisie change Q ou h/u
 * (revue de 2.6, F26-25). Une v1 (`v3Breakdown` absent) garde ses lignes telles quelles.
 */
export function resolveEditorQualityItems<T extends EditorEstimateItem>(
  items: T[],
  v3Breakdown: EstimateV3Breakdown | null | undefined
): T[] {
  return v3Breakdown === undefined ? items : (applyEstimateV3PreviewToItems(items, indexEstimateV3Lines(v3Breakdown)) as T[]);
}
