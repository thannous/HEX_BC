import { createHash } from "node:crypto";
import { compareQuantityPairs, isSquareMetres, QUANTITY_REVIEW_PERCENT, supportsPrintedAreaComparison, surfaceBasisMentions, surfaceLineBasis } from "@/lib/takeoff/quantity-policy";
import type { RuleLine, RulePage } from "@/lib/takeoff/rules/evaluate";
import type { TakeoffRuleResult } from "@/lib/takeoff/rules/types";

export function expectedSurfaceBasis(line: RuleLine) {
  const designation = surfaceLineBasis(line.designation);
  return designation === "equipped" || line.expected_surface_basis === undefined ? designation : line.expected_surface_basis;
}

export function printedSurfaceBasis(line: RuleLine, page: RulePage | undefined) {
  const mentions = surfaceBasisMentions(line.inputs?.room ?? "");
  // The conservative scale fallback can choose a candidate among several sheets. A declaration requires a unique page.
  const basisPage = mentions.length === 0 && !line.ambiguousCalibrationSource ? page : undefined;
  return { basisPage, printedBasis: mentions.length > 1 ? null : mentions[0] ?? basisPage?.surfaceBasis?.declaration?.basis ?? null };
}

export function comparableFloor(printedBasis: ReturnType<typeof printedSurfaceBasis>["printedBasis"], expectedBasis: ReturnType<typeof expectedSurfaceBasis>) {
  // The measured polygon describes the net floor. SHAB and the equipped area require their own measurement.
  return printedBasis === "net_floor" && expectedBasis === "net_floor";
}

export function comparableSurfaceScale(line: RuleLine, page: RulePage | undefined, dimension: TakeoffRuleResult | null | undefined) {
  return !line.ambiguousCalibrationSource && supportsPrintedAreaComparison(page?.scale?.status)
    && dimension?.status !== "fail";
}

export type AreaQuantityContext = { policy: ReturnType<typeof compareQuantityPairs>; key: string };

export function areaQuantityGroupKey(line: RuleLine) {
  return line.is_excluded ? `excluded:${line.id}` : line.quantity_line_key ?? line.id;
}

/** Only included contributions to the same actual estimate line share a denominator. */
export function areaQuantityContexts(lines: readonly RuleLine[], pages: ReadonlyMap<string, RulePage>,
  scaleChecks: ReadonlyMap<string, TakeoffRuleResult | null>) {
  const groups = new Map<string, RuleLine[]>();
  for (const line of lines) {
    if (line.inputs?.kind !== "surface" || !isSquareMetres(line.unit) || expectedSurfaceBasis(line) === "equipped") continue;
    const key = areaQuantityGroupKey(line);
    groups.set(key, [...(groups.get(key) ?? []), line]);
  }
  const contexts = new Map<string, AreaQuantityContext>();
  for (const [group, members] of groups) {
    members.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const state = members.map(line => {
      const page = line.page_key ? pages.get(line.page_key) : undefined;
      const { basisPage, printedBasis } = printedSurfaceBasis(line, page);
      const basis = expectedSurfaceBasis(line);
      const dimension = scaleChecks.get(line.id);
      const scale = page?.scale ? { status: page.scale.status, reason: page.scale.reason, denominator: page.denominator,
        calibration: page.scale.calibration?.denominator,
        failure: dimension?.status === "fail" ? [dimension.code, dimension.details?.quantity_context_key] : null } : null;
      return { id: line.id, page: line.page_key, printed: line.inputs?.printed_m2,
        measured: line.geometry?.area_m2 ?? line.inputs?.model_quantity, label: line.inputs?.room,
        basis, printedBasis, declaration: basisPage?.surfaceBasis?.revision, scale,
        comparable: comparableFloor(printedBasis, basis) && comparableSurfaceScale(line, page, dimension) };
    });
    const reference = members[0]?.quantity_line_reference;
    const key = createHash("sha256").update(JSON.stringify({ group, reference, state })).digest("hex");
    const pairs = state.flatMap(({ printed, measured, comparable }) =>
      comparable && typeof printed === "number" && printed > 0 && typeof measured === "number" && measured >= 0
        ? [{ reference: printed, measured }] : []);
    const compared = compareQuantityPairs(pairs);
    const policy = compared && reference !== undefined ? { ...compared, reference,
      percentGap: reference > 0 ? compared.absoluteGap / reference * 100 : null,
      requiresReview: compared.absoluteGap > reference * QUANTITY_REVIEW_PERCENT / 100 + 1e-9 } : compared;
    for (const member of members) contexts.set(member.id, { policy, key });
  }
  return contexts;
}
