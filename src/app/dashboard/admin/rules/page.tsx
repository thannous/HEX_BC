import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { PlusIcon } from "lucide-react";

import { EmptyState } from "@/components/layout/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { OneLine } from "@/components/ui/one-line";
import { RegisterCard, RegisterTableScroll } from "@/components/ui/register-card";
import { registerColumnTells } from "@/components/ui/register-columns";
import { getUserContext } from "@/lib/auth/server";
import {
  createEstimateRuleForCurrentTenant,
  deleteEstimateRuleForCurrentTenant,
  listEstimateRulesForCurrentTenant,
  updateEstimateRuleForCurrentTenant,
} from "@/lib/estimates/rules-admin-server";
import {
  DEFAULT_APPROVAL_THRESHOLD_EUROS,
  formatRuleThreshold,
  toDisplayedRuleThreshold,
  toPersistedRuleThreshold,
} from "@/lib/estimates/rule-threshold";

import { RuleRowActions } from "./RuleRowActions";

type RuleType =
  | "min_margin"
  | "max_discount"
  | "require_approval"
  | "critical_exceptions_max"
  | "missing_line_evidence_max"
  | "dpgf_coverage_min"
  | "takeoff_evidence_coverage_min";
type ScopeType = "global" | "category" | "client";
type RuleAction = "warn" | "block" | "require_approval";

const RULE_TYPE_OPTIONS: Array<{ value: RuleType; label: string }> = [
  { value: "min_margin", label: "Marge minimum" },
  { value: "max_discount", label: "Remise maximum" },
  { value: "require_approval", label: "Seuil montant HT" },
  { value: "dpgf_coverage_min", label: "Couverture DPGF minimum" },
  {
    value: "takeoff_evidence_coverage_min",
    label: "Couverture des preuves de métré minimum",
  },
  {
    value: "critical_exceptions_max",
    label: "Exceptions critiques maximum",
  },
  {
    value: "missing_line_evidence_max",
    label: "Lignes sans preuve maximum",
  },
];

const SCOPE_TYPE_OPTIONS: Array<{ value: ScopeType; label: string }> = [
  { value: "global", label: "Global" },
  { value: "category", label: "Catégorie" },
  { value: "client", label: "Client" },
];

const ACTION_OPTIONS: Array<{ value: RuleAction; label: string }> = [
  { value: "warn", label: "Alerte" },
  { value: "block", label: "Blocage" },
  { value: "require_approval", label: "Demande d'approbation" },
];

function normalizeOptionalUuid(value: FormDataEntryValue | null) {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseRequiredEnum<T extends string>(input: {
  value: FormDataEntryValue | null;
  fieldName: string;
  allowed: readonly T[];
}): T {
  const value = typeof input.value === "string" ? input.value.trim() : "";

  if ((input.allowed as readonly string[]).includes(value)) {
    return value as T;
  }

  throw new Error(`${input.fieldName} invalide.`);
}

function parseThresholdValue(
  value: FormDataEntryValue | null,
  ruleType: RuleType,
) {
  const raw = typeof value === "string" ? value.trim().replace(",", ".") : "";
  const parsed = Number.parseFloat(raw);

  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error("Seuil invalide.");
  }

  return toPersistedRuleThreshold(ruleType, parsed);
}

async function createRuleAction(formData: FormData) {
  "use server";

  const ruleType = parseRequiredEnum<RuleType>({
    value: formData.get("rule_type"),
    fieldName: "Type",
    allowed: RULE_TYPE_OPTIONS.map((option) => option.value),
  });

  const scopeType = parseRequiredEnum<ScopeType>({
    value: formData.get("scope_type"),
    fieldName: "Portée",
    allowed: SCOPE_TYPE_OPTIONS.map((option) => option.value),
  });

  const action = parseRequiredEnum<RuleAction>({
    value: formData.get("action"),
    fieldName: "Action",
    allowed: ACTION_OPTIONS.map((option) => option.value),
  });

  await createEstimateRuleForCurrentTenant({
    rule_type: ruleType,
    scope_type: scopeType,
    scope_id: normalizeOptionalUuid(formData.get("scope_id")),
    threshold_value: parseThresholdValue(
      formData.get("threshold_value"),
      ruleType,
    ),
    action,
    is_active: formData.get("is_active") === "on",
  });

  revalidatePath("/dashboard/admin/rules");
}

async function updateRuleAction(formData: FormData) {
  "use server";

  const ruleId = normalizeOptionalUuid(formData.get("rule_id"));
  if (!ruleId) {
    throw new Error("Règle introuvable.");
  }

  const ruleType = parseRequiredEnum<RuleType>({
    value: formData.get("rule_type"),
    fieldName: "Type",
    allowed: RULE_TYPE_OPTIONS.map((option) => option.value),
  });

  const scopeType = parseRequiredEnum<ScopeType>({
    value: formData.get("scope_type"),
    fieldName: "Portée",
    allowed: SCOPE_TYPE_OPTIONS.map((option) => option.value),
  });

  const action = parseRequiredEnum<RuleAction>({
    value: formData.get("action"),
    fieldName: "Action",
    allowed: ACTION_OPTIONS.map((option) => option.value),
  });

  await updateEstimateRuleForCurrentTenant({
    id: ruleId,
    patch: {
      rule_type: ruleType,
      scope_type: scopeType,
      scope_id: normalizeOptionalUuid(formData.get("scope_id")),
      threshold_value: parseThresholdValue(
        formData.get("threshold_value"),
        ruleType,
      ),
      action,
      is_active: formData.get("is_active") === "on",
    },
  });

  revalidatePath("/dashboard/admin/rules");
}

async function toggleRuleAction(formData: FormData) {
  "use server";

  const ruleId = normalizeOptionalUuid(formData.get("rule_id"));
  if (!ruleId) {
    throw new Error("Règle introuvable.");
  }

  const ruleType = parseRequiredEnum<RuleType>({
    value: formData.get("rule_type"),
    fieldName: "Type",
    allowed: RULE_TYPE_OPTIONS.map((option) => option.value),
  });

  const scopeType = parseRequiredEnum<ScopeType>({
    value: formData.get("scope_type"),
    fieldName: "Portée",
    allowed: SCOPE_TYPE_OPTIONS.map((option) => option.value),
  });

  const action = parseRequiredEnum<RuleAction>({
    value: formData.get("action"),
    fieldName: "Action",
    allowed: ACTION_OPTIONS.map((option) => option.value),
  });

  const nextIsActive = formData.get("next_is_active") === "true";

  await updateEstimateRuleForCurrentTenant({
    id: ruleId,
    patch: {
      rule_type: ruleType,
      scope_type: scopeType,
      scope_id: normalizeOptionalUuid(formData.get("scope_id")),
      threshold_value: parseThresholdValue(
        formData.get("threshold_value"),
        ruleType,
      ),
      action,
      is_active: nextIsActive,
    },
  });

  revalidatePath("/dashboard/admin/rules");
}

async function deleteRuleAction(formData: FormData) {
  "use server";

  const ruleId = normalizeOptionalUuid(formData.get("rule_id"));
  if (!ruleId) {
    throw new Error("Règle introuvable.");
  }

  await deleteEstimateRuleForCurrentTenant(ruleId);
  revalidatePath("/dashboard/admin/rules");
}

function renderRuleTypeLabel(value: RuleType) {
  return RULE_TYPE_OPTIONS.find((option) => option.value === value)?.label ?? value;
}

function renderScopeTypeLabel(value: ScopeType) {
  return SCOPE_TYPE_OPTIONS.find((option) => option.value === value)?.label ?? value;
}

function renderActionLabel(value: RuleAction) {
  return ACTION_OPTIONS.find((option) => option.value === value)?.label ?? value;
}

export default async function AdminRulesPage() {
  const { profile, tenantId } = await getUserContext();

  if (!profile || !tenantId || profile.tenant_role !== "admin") {
    redirect("/dashboard/profile");
  }

  const { rules } = await listEstimateRulesForCurrentTenant();
  const showScopeId = registerColumnTells(rules.map((rule) => rule.scope_id));
  const options = { types: RULE_TYPE_OPTIONS, scopes: SCOPE_TYPE_OPTIONS, actions: ACTION_OPTIONS };

  return (
    <div className="animate-fade-in">
      <PageHeader
        breadcrumbs={[
          { label: "Administration", href: "/dashboard/admin" },
          { label: "Règles de contrôle" },
        ]}
        title="Règles de contrôle"
      />

      <div className="flex flex-col gap-6">
        <RegisterCard title="Nouvelle règle" className="@container">
          <form action={createRuleAction} className="grid items-start gap-4 @lg:grid-cols-2 @2xl:grid-cols-3 @5xl:grid-cols-5">
            <Field>
              <FieldLabel htmlFor="rule-create-type">Type</FieldLabel>
              <NativeSelect id="rule-create-type" name="rule_type" defaultValue="require_approval">
                {RULE_TYPE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </NativeSelect>
            </Field>

            <Field>
              <FieldLabel htmlFor="rule-create-scope">Portée</FieldLabel>
              <NativeSelect id="rule-create-scope" name="scope_type" defaultValue="global">
                {SCOPE_TYPE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </NativeSelect>
            </Field>

            <Field>
              <FieldLabel htmlFor="rule-create-scope-id">Identifiant visé</FieldLabel>
              <Input
                id="rule-create-scope-id"
                name="scope_id"
                type="text"
                placeholder="Identifiant, facultatif"
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="rule-create-threshold">Seuil</FieldLabel>
              <Input
                id="rule-create-threshold"
                name="threshold_value"
                type="number"
                min="0"
                step="0.01"
                defaultValue={DEFAULT_APPROVAL_THRESHOLD_EUROS}
                aria-describedby="rule-create-threshold-hint"
                required
              />
              <FieldDescription id="rule-create-threshold-hint" className="text-xs">
                Approbation : montant en € HT. La règle joue dès ce seuil.
              </FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor="rule-create-action">Action</FieldLabel>
              <NativeSelect id="rule-create-action" name="action" defaultValue="require_approval">
                {ACTION_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </NativeSelect>
            </Field>

            <div className="flex items-center justify-end gap-4 @lg:col-span-full @2xl:col-span-1 @2xl:pt-6 @5xl:col-span-full @5xl:pt-0">
              <label className="inline-flex min-h-11 items-center gap-2 text-sm text-foreground-secondary">
                <input name="is_active" type="checkbox" defaultChecked />
                Active
              </label>
              <button type="submit" className={buttonVariants({ variant: "primary" })}>
                <PlusIcon aria-hidden="true" />
                Ajouter la règle
              </button>
            </div>
          </form>
        </RegisterCard>

        <RegisterCard flush title="Règles configurées">
          {rules.length === 0 ? <EmptyState variant="plain" title="Aucune règle configurée" /> : (
            <RegisterTableScroll label="Règles configurées">
              <table className="register-table" data-register="synthese">
                <thead>
                  <tr>
                    <th scope="col">Règle</th>
                    <th scope="col">Portée</th>
                    {showScopeId ? <th scope="col">Identifiant</th> : null}
                    <th scope="col" data-figure>Seuil</th>
                    <th scope="col" className="ps-6">Action</th>
                    <th scope="col">État</th>
                    <th scope="col"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {rules.map((rule) => (
                    <tr key={rule.id}>
                      <td>{renderRuleTypeLabel(rule.rule_type)}</td>
                      <td>{renderScopeTypeLabel(rule.scope_type)}</td>
                      {showScopeId ? (
                        <td className="max-w-40 text-muted-foreground">
                          {rule.scope_id ? <OneLine className="font-mono text-xs">{rule.scope_id}</OneLine> : "—"}
                        </td>
                      ) : null}
                      <td data-figure>{formatRuleThreshold(rule.rule_type, rule.threshold_value)}</td>
                      <td className="ps-6">{renderActionLabel(rule.action)}</td>
                      <td>
                        <Badge variant={rule.is_active ? "success" : "neutral"} size="sm">
                          {rule.is_active ? "Active" : "Inactive"}
                        </Badge>
                      </td>
                      <td>
                        <RuleRowActions
                          rule={{
                            id: rule.id,
                            rule_type: rule.rule_type,
                            scope_type: rule.scope_type,
                            scope_id: rule.scope_id ?? "",
                            threshold_value: toDisplayedRuleThreshold(rule.rule_type, rule.threshold_value),
                            action: rule.action,
                            is_active: rule.is_active,
                          }}
                          typeLabel={renderRuleTypeLabel(rule.rule_type)}
                          scopeLabel={renderScopeTypeLabel(rule.scope_type)}
                          options={options}
                          updateAction={updateRuleAction}
                          toggleAction={toggleRuleAction}
                          deleteAction={deleteRuleAction}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </RegisterTableScroll>
          )}
        </RegisterCard>
      </div>
    </div>
  );
}
