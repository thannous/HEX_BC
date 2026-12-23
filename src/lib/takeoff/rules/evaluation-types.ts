import type { TakeoffPageIdentity } from "@/lib/takeoff/page-contributions";
import type { PageSurfaceBasis } from "@/lib/takeoff/page-surface-basis";
import type { SurfaceBasis } from "@/lib/takeoff/quantity-policy";
import type { PlanRevisionIssue } from "@/lib/takeoff/rules/plan-revisions";
import type { PageAnchors, Registration } from "@/lib/takeoff/rules/registration";
import type { SurfaceZone } from "@/lib/takeoff/surface-deduction-contracts";
import type { VectorItemGeometry } from "@/lib/takeoff/vectors/persistence";
import type { TakeoffFrameTransform, TakeoffRuleInputs, TakeoffRuleResult } from "@/lib/takeoff/rules/types";
import type { Centreline, Perimeter } from "@/lib/takeoff/rules/zone-overlap";
import type { QuantityReduction } from "@/lib/takeoff/quantity-reductions";
import type { CalibrationCheck } from "@/lib/takeoff/vectors/calibration-check";

export type RulePage = {
  key: string;
  job_id: string;
  /** Order of the page in the version (job creation, then page): the first page of a level is its common frame. */
  order: number;
  level: string | null;
  zone: string | null;
  /** The page's vector scale (TI-662), or null when no vector reading of the page exists. */
  scale: { status: "verified" | "format" | "calibrated" | "unverified" | "zoned"; reason: string | null;
    zones?: readonly { denominator: number; status: string; cotes?: readonly unknown[] }[]; view?: { denominator: number };
    calibration?: { denominator: number; checks?: readonly CalibrationCheck[] } | null } | null;
  /** Its scale denominator, when measurable: the band of its drawing sets the smallest duplicate (minCommonLength). */
  denominator?: number | null;
  anchors: PageAnchors | null;
  surfaceBasis?: PageSurfaceBasis | null;
  surfaceSheet?: { file_name: string | null; page: number; revision: string | null };
  /** The plan document and page this page reads (page-contributions.ts); null or absent when unknown. */
  identity?: TakeoffPageIdentity | null;
  revisionIssues?: readonly PlanRevisionIssue[];
};

export type RuleLine = {
  id: string;
  job_id: string;
  page_key: string | null;
  designation: string;
  unit: string;
  quantity: number;
  is_excluded: boolean;
  /** Automatically excluded vector alternative: compare its drawing without retaining its quantity. */
  unselected_vector?: boolean;
  /** A line of an applied job: compared, never written. */
  frozen: boolean;
  /** A user attested the line's current quantity with its category (TI-686 D12): a quantity to enter is entered. */
  quantity_entered?: boolean;
  quantity_entry_note?: string | null;
  /** Persisted lines always supply this, including historical lines with an empty list. */
  quantity_reductions?: readonly QuantityReduction[];
  /** Actual estimate line, assigned server-side from the DPGF links or a unique exact match. */
  quantity_line_key?: string;
  quantity_line_reference?: number;
  expected_surface_basis?: SurfaceBasis | null;
  inputs: TakeoffRuleInputs | null;
  /** Vector geometry in page metres (TI-662); a filled room's holes (TI-677): what its floor leaves out inside its polygon. */
  ambiguousCalibrationSource?: boolean;
  calibrationSurface?: { geometry: VectorItemGeometry; deductions: readonly SurfaceZone[] };
  geometry: { scale_zone?: number; segments_m: readonly Centreline[]; polygon_m: readonly number[] | null; holes_m?: ReadonlyArray<readonly number[]> | null;
    calibration_outline_m?: readonly number[]; bounds_m?: Perimeter; length_m: number | null; area_m2: number | null } | null;
};

export type LevelRegistration = {
  level: string;
  reference: string;
  page: string;
  registration: Registration | { status: "reference" };
};

export type RuleEvaluation = {
  results: Map<string, TakeoffRuleResult[]>;
  /** Transform of each page compared for duplicates (identity for the first page of its level), null when not registered. */
  transforms: Map<string, TakeoffFrameTransform | null>;
  registrations: LevelRegistration[];
};
