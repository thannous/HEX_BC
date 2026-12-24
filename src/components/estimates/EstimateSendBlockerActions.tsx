import Link from "next/link";

import { Button, buttonVariants } from "@/components/ui/button";
import type { SettingsSection } from "@/lib/estimates/editor-settings-state";
import type { EstimateSendGatingFlag } from "@/lib/estimates/version-lifecycle-client";

type Flag = Pick<EstimateSendGatingFlag, "key" | "details">;
type Destination = "approval" | "margin" | "discount" | "takeoff" | "versionZero";

// A single card can group several rules. Never infer a destination from the translated message.
function destinations(flag: Flag) {
  const result = new Set<Destination>();
  if (flag.key === "version_zero_review_pending") result.add("versionZero");
  if (flag.key === "margin_not_configured" || flag.key === "total_exceeds_budget") result.add("margin");
  if (flag.key !== "rule_violation") return result;

  // The compact detail page omits rule data. Its category alone does not imply a request.
  for (const signals of [flag.details?.violations, flag.details?.unavailable_signals]) {
    if (!Array.isArray(signals)) continue;
    for (const signal of signals) {
      if (!signal || typeof signal !== "object") continue;
      const { action, rule_type: rule } = signal;
      if (action === "require_approval" || rule === "require_approval") result.add("approval");
      if (rule === "min_margin") result.add("margin");
      if (rule === "max_discount") result.add("discount");
      if (rule === "dpgf_coverage_min" || rule === "takeoff_evidence_coverage_min") result.add("takeoff");
    }
  }
  return result;
}

export type SendBlockerNavigation = {
  onOpenSettings?: (section: SettingsSection) => void;
  onOpenVersionZero?: () => void;
  /** The screen already carries the way to the validation, beside these points: they do not repeat it. */
  validationShown?: boolean;
};

export function EstimateSendBlockerActions({
  flag, versionId, projectId, onOpenSettings, onOpenVersionZero, validationShown = false, disabled = false,
}: SendBlockerNavigation & {
  flag: Flag;
  versionId: string;
  projectId: string | null;
  disabled?: boolean;
}) {
  const targets = destinations(flag);
  const link = (href: string, label: string) => disabled
    ? <Button type="button" size="sm" variant="outline" disabled>{label}</Button>
    : <Link href={href} prefetch={false} className={buttonVariants({ variant: "outline", size: "sm" })}>{label}</Link>;

  return (
    <>
      {targets.has("approval") && !validationShown && link(`/dashboard/estimates/${versionId}#approval`, "Ouvrir la validation")}
      {targets.has("takeoff") && projectId && link(`/dashboard/affaires/${projectId}?view=takeoff`, "Métrés de l’affaire")}
      {targets.has("margin") && onOpenSettings && (
        <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => onOpenSettings("margin")}>
          Revoir les prix
        </Button>
      )}
      {targets.has("discount") && onOpenSettings && (
        <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => onOpenSettings("discount")}>
          Revoir la remise
        </Button>
      )}
      {targets.has("versionZero") && onOpenVersionZero && (
        <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={onOpenVersionZero}>
          Revoir la version zéro
        </Button>
      )}
    </>
  );
}
