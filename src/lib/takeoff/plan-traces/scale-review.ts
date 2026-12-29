import { activeCalibrationChecks, calibrationZone } from "@/lib/takeoff/vectors/calibration-check";
import { boxWithin } from "@/lib/takeoff/vectors/geometry";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import { excludedScaleView, type Cote } from "@/lib/takeoff/vectors/scale";

import type { PlanTraceHandScale } from "./contracts";
import type { PlanPageSize } from "./geometry";
import { cartoucheHandScale, handScaleDenominator, planTraceView } from "./scale";

type Scale = VectorPageRecord["scale"];
type Dimension = Pick<Cote, "value_m" | "measured_m" | "consistent" | "text">;
export type ScaleState = "missing" | "check" | "confirmed" | "verified";

/** Agreement with the least concordant control, never a probability or a share of the controls that passed. */
export function scaleAgreement(cotes: readonly Dimension[]) {
  let worst: { cote: Dimension; error: number } | null = null;
  for (const cote of cotes) {
    if (!(cote.value_m > 0) || !(cote.measured_m > 0)) continue;
    const error = Math.abs(cote.value_m - cote.measured_m) / cote.value_m;
    if (!worst || error > worst.error) worst = { cote, error };
  }
  if (!worst) return null;
  const percent = Math.max(0, Math.min(worst.error > 1e-6 ? 99.9 : 100, Math.round(1000 * (1 - worst.error)) / 10));
  return { cote: worst.cote, percent };
}

export type ScaleReview = {
  state: ScaleState;
  denominator: number | null;
  agreement: ReturnType<typeof scaleAgreement>;
  note?: string;
};

function assessed(denominator: number | null, dimensions: readonly Dimension[], verified: boolean, conflict: boolean): ScaleReview {
  const agreement = scaleAgreement(dimensions);
  if (conflict || dimensions.some(cote => !cote.consistent)) {
    return { state: "check", denominator, agreement, note: "Les contrôles se contredisent. Vérifiez une cote connue." };
  }
  if (verified && agreement && denominator && dimensions.every(cote => cote.measured_m > 0 && cote.value_m > 0)) {
    return { state: "verified", denominator, agreement };
  }
  return { state: denominator ? "check" : "missing", denominator, agreement: null };
}

export function reviewViews(scale: Scale, hand: PlanTraceHandScale | null, size: PlanPageSize) {
  const manual = hand && handScaleDenominator(hand, size);
  const posed = hand ? planTraceView(scale, size, { kind: "length", points: [hand.from, hand.to] }) : -1;
  const failures = activeCalibrationChecks(scale.calibration?.checks)
    .filter(check => !check.comparison.consistent)
    .map(check => check.zone && calibrationZone(check.zone));
  return (scale.zones ?? []).flatMap((zone, index) => {
    if (excludedScaleView(scale.zones, index)) return [];
    const frame = zone.bounds_pt;
    const conflict = failures.some(box => {
      if (!box) return true;
      if (frame) return box.x0 < frame.x1 && box.x1 > frame.x0 && box.y0 < frame.y1 && box.y1 > frame.y0;
      // The unframed main view excludes the interior of every detail.
      return !scale.zones?.some(detail => detail.bounds_pt && boxWithin(box, detail.bounds_pt));
    });
    const result: ScaleReview = index === posed && manual && "denominator" in manual && zone.status !== "verified" && !conflict
      ? { state: "confirmed", denominator: manual.denominator, agreement: null }
      : assessed(zone.denominator, zone.cotes, zone.status === "verified", conflict || zone.status === "dimension_mismatch");
    return [{ ...result, title: zone.title, index }];
  });
}

export function reviewPageScale(scale: Scale | null, manual: number | null, printed: number | null,
  localCotes: readonly Dimension[] = []): ScaleReview {
  const calibration = scale?.calibration;
  const cartouche = scale?.cartouche;
  const checks = activeCalibrationChecks(calibration?.checks);
  const conflict = checks.some(check => !check.comparison.consistent);
  if (manual && !conflict) {
    const matching = printed && Math.abs(printed - manual) < 1e-6 ? localCotes : [];
    if (matching.some(cote => !cote.consistent)) return assessed(manual, matching, false, true);
    if (localCotes.some(cote => !cote.consistent)) {
      return { state: "confirmed", denominator: manual, agreement: null,
        note: "La cote posée remplace une échelle imprimée contradictoire. Pointez une autre cote pour la modifier." };
    }
    return { state: "confirmed", denominator: manual, agreement: scaleAgreement(matching) };
  }
  if (scale?.reason === "ambiguous_scale" || calibration?.multiple_scales) {
    return { state: "check", denominator: null, agreement: null, note: "Plusieurs échelles. Vérifiez les vues dans la préparation du métré." };
  }
  const denominator = scale?.denominator ?? cartouche?.denominator ?? printed;
  const dimensions = [...(scale?.cotes ?? localCotes), ...checks.map(check => check.comparison)];
  // A calibration can correct a title block after printing to fit. Its checks refer to the corrected denominator.
  const mismatch = scale?.reason === "dimension_mismatch" ||
    Boolean(scale?.status !== "calibrated" && cartouche && denominator !== cartouche.denominator);
  // scaleProvenByPipes keeps rejected numeric candidates in cotes. They are not measurements of the accepted ratio.
  // Never turn a share of matching pipe labels into a geometric accuracy percentage.
  if (!conflict && !mismatch && !calibration && scale?.status === "verified" && scale.denominator && scale.pipes?.matched) {
    return { state: "verified", denominator, agreement: null,
      note: `Vérification automatique sur les réseaux. ${scale.pipes.matched} diamètres concordants sur ${scale.pipes.labels} repérés.` };
  }
  const proven = scale ? Boolean(cartouche && scale.status === "verified") : Boolean(printed && localCotes.length);
  const review = assessed(denominator, dimensions, proven, conflict || mismatch);
  if (review.note || review.state === "verified") return review;
  if (calibration && scale?.status === "calibrated") {
    return { state: "confirmed", denominator, agreement: scaleAgreement(dimensions), note: "Échelle calibrée lors de la préparation." };
  }
  return review;
}

/** Never offer a global ratio in a view, contrary to a dimension or instead of a protected calibration. */
export function allowsPageRatio(scale: Scale | null, size: PlanPageSize) {
  if (!scale) return true;
  if (scale.status !== "unverified" && scale.status !== "format") return false;
  if (scale.calibration || scale.reason === "ambiguous_scale" || scale.reason === "dimension_mismatch") return false;
  return !scale.cartouche || Boolean(cartoucheHandScale(scale, size));
}
