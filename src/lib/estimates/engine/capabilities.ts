/** Les moteurs de calcul pris en charge et leurs capacités. */

import { NamedRefusal } from "@/lib/http/api-error";

export type EstimateEngineVersion = 1 | 3;

export function isRetiredEstimateEngine(engine: unknown): engine is 2 {
  return engine === 2;
}

/** Moteur historique (1), seul accepté par `estimate-calculations.ts`. */
export type CalcEngineVersion = Exclude<EstimateEngineVersion, 3>;

export const ESTIMATE_ENGINE_UNAVAILABLE_MESSAGE =
  "Ce devis utilise le moteur de calcul 3, pas encore disponible pour cette action.";

/** Refus nomme d'une action pas encore disponible en moteur 3 (HTTP 409 dans les routes). */
export class EstimateEngineUnavailableError extends NamedRefusal {
  readonly status = 409;
  readonly engineVersion = 3;

  constructor() {
    super("ESTIMATE_ENGINE_UNAVAILABLE", ESTIMATE_ENGINE_UNAVAILABLE_MESSAGE);
    this.name = "EstimateEngineUnavailableError";
  }
}

/** Refusal of the database: no version is created on engine 1 any more, a copy of one included. */
export const ESTIMATE_ENGINE_READ_ONLY_CODE = "ESTIMATE_ENGINE_READ_ONLY";

/** What replaces the copy: the lines of an engine 1 estimate can still be imported, section by section. */
export const ESTIMATE_ENGINE_READ_ONLY_NEXT_STEP =
  "créez un nouveau devis, puis reprenez les lignes de l’ancien avec « Importer depuis un autre devis ». "
  + "Les prix seront recalculés avec les coefficients du nouveau devis.";

export type EstimateEngineVersionErrorCode =
  | "ESTIMATE_CALC_ENGINE_MISSING"
  | "ESTIMATE_CALC_ENGINE_UNSUPPORTED";

/** Colonne `calc_engine_version` absente ou hors domaine : jamais de moteur par defaut. */
export class EstimateEngineVersionError extends Error {
  readonly code: EstimateEngineVersionErrorCode;
  readonly status = 500;

  constructor(code: EstimateEngineVersionErrorCode, message: string) {
    super(message);
    this.name = "EstimateEngineVersionError";
    this.code = code;
  }
}

/** Branche impossible d'un aiguillage exhaustif sur le moteur. */
export function assertNever(value: never): never {
  throw new EstimateEngineVersionError(
    "ESTIMATE_CALC_ENGINE_UNSUPPORTED",
    `Moteur de calcul non pris en charge : ${String(value)}.`
  );
}

/**
 * Lecture stricte du moteur d'une ligne de version, pour les chemins
 * contractuels : la colonne doit etre portee par la ligne elle-meme (une liste
 * `select` qui l'oublie echoue) et valoir exactement 1 ou 3.
 */
export function requireEstimateEngineVersion(
  row: object | null | undefined
): EstimateEngineVersion {
  if (!row || !Object.hasOwn(row, "calc_engine_version")) {
    throw new EstimateEngineVersionError(
      "ESTIMATE_CALC_ENGINE_MISSING",
      "Le moteur de calcul de la version est absent."
    );
  }
  const value = (row as { calc_engine_version?: unknown }).calc_engine_version;
  switch (value) {
    case 1:

    case 3:
      return value;
    default:
      throw new EstimateEngineVersionError(
        "ESTIMATE_CALC_ENGINE_UNSUPPORTED",
        `Moteur de calcul non pris en charge : ${String(value)}.`
      );
  }
}

/**
 * Chemin non encore adapte au moteur 3 : renvoie le moteur historique, ou
 * refuse une v3 par son nom.
 */
export function requireHistoricalEngine(engine: EstimateEngineVersion): CalcEngineVersion {
  switch (engine) {
    case 1:
    return engine;
    case 3:
      throw new EstimateEngineUnavailableError();
    default:
      return assertNever(engine);
  }
}

/** Le moteur fige un instantane de calcul. */
export function engineFreezesSnapshot(engine: EstimateEngineVersion): boolean {
  switch (engine) {
    case 1:
      return false;

    case 3:
      return true;
    default:
      return assertNever(engine);
  }
}

/**
 * Lot 2, sous-lot 2.5 (D5) : coefficients de vente FO/MO par version, marge fixe a 1, contexte
 * fige v3 et marque nette (`cost_subtotal_cents`).
 */
export function usesSaleCoefficients(engine: EstimateEngineVersion): engine is 3 {
  switch (engine) {
    case 1:
    return false;
    case 3:
      return true;
    default:
      return assertNever(engine);
  }
}

/** Lot 2, sous-lot 2.5 (D4, D9) : heures par unite, unite et statut de ligne en colonnes. */
export function usesPerUnitLabor(engine: EstimateEngineVersion): engine is 3 {
  return usesSaleCoefficients(engine);
}
