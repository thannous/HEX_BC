import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { readAllRows } from "@/lib/supabase/read-all";
import {
  badRequest,
  forbidden,
  mapSupabaseError,
  notFound,
  unprocessableEntity,
} from "@/lib/http/api-response";
import {
  TakeoffErrorCode,
  toTakeoffError,
} from "@/lib/takeoff/errors";
import { TakeoffMappingRuleSchema } from "@/lib/takeoff/schemas";
import { toValidationIssues } from "@/lib/takeoff/validation-issues";
import type {
  CreateTakeoffMappingRuleInput,
  TakeoffMappingRule,
  TakeoffMappingRuleDeleteResponse,
  TakeoffMappingRuleMutationResponse,
  TakeoffMappingRulesListResponse,
  UpdateTakeoffMappingRuleInput,
} from "@/lib/takeoff/types";
import { selectColumns } from "@/lib/supabase/select-columns";
import type { Database, Json } from "@/types/database";

const TAKEOFF_TENANT_ADMIN_ROLE = "admin";

const TAKEOFF_MAPPING_RULES_SELECT = selectColumns(
  "id",
  "tenant_id",
  "created_at",
  "updated_at",
  "created_by",
  "name",
  "match_pattern",
  "match_type",
  "action",
  "action_params",
  "priority",
  "is_active",
);

type TakeoffMappingRuleRow = {
  id: string;
  tenant_id: string;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  name: string;
  match_pattern: string;
  match_type: string;
  action: string;
  action_params: unknown;
  priority: number;
  is_active: boolean;
};

function assertTakeoffMappingRulesAdminRole(tenantRole: string) {
  if (tenantRole === TAKEOFF_TENANT_ADMIN_ROLE) return;

  throw forbidden(
    "Seul un administrateur peut gérer les règles de mapping takeoff."
  );
}

function normalizeTakeoffMappingRuleRow(row: TakeoffMappingRuleRow): TakeoffMappingRule {
  const parsed = TakeoffMappingRuleSchema.safeParse(row);

  if (!parsed.success) {
    throw unprocessableEntity(
      "Règle de mapping takeoff invalide.",
      {
        issues: toValidationIssues(parsed.error),
      },
      "VALIDATION_ERROR"
    );
  }

  return parsed.data;
}

function assertRegexMatchPatternIsValid(matchType: string, matchPattern: string) {
  if (matchType !== "regex") return;

  try {
    new RegExp(matchPattern);
  } catch {
    throw unprocessableEntity(
      "Le champ match_pattern doit être une regex valide.",
      {
        match_type: matchType,
        match_pattern: matchPattern,
      },
      "VALIDATION_ERROR"
    );
  }
}

type MappingRules = Database["public"]["Tables"]["takeoff_mapping_rules"];

function buildTakeoffMappingRuleInsertPayload(input: {
  tenantId: string;
  userId: string;
  rule: CreateTakeoffMappingRuleInput;
}) {
  const payload: MappingRules["Insert"] = {
    tenant_id: input.tenantId,
    created_by: input.userId,
    name: input.rule.name,
    match_pattern: input.rule.match_pattern,
    match_type: input.rule.match_type,
    action: input.rule.action,
    action_params: input.rule.action_params as NonNullable<Json>,
  };

  if ("priority" in input.rule) {
    payload.priority = input.rule.priority;
  }

  if ("is_active" in input.rule) {
    payload.is_active = input.rule.is_active;
  }

  return payload;
}

function buildTakeoffMappingRuleUpdatePayload(input: UpdateTakeoffMappingRuleInput) {
  const payload: MappingRules["Update"] = {};

  if ("name" in input) payload.name = input.name;
  if ("match_pattern" in input) payload.match_pattern = input.match_pattern;
  if ("match_type" in input) payload.match_type = input.match_type;
  if ("action" in input) payload.action = input.action;
  if ("action_params" in input) payload.action_params = input.action_params as NonNullable<Json>;
  if ("priority" in input) payload.priority = input.priority;
  if ("is_active" in input) payload.is_active = input.is_active;

  return payload;
}

export async function listActiveTakeoffMappingRules(input: {
  supabase: Awaited<ReturnType<typeof getAuthenticatedContext>>["supabase"];
  tenantId: string;
}): Promise<TakeoffMappingRule[]> {
  // Read in full, page by page in their order of application: a tenant may hold more rules than one response.
  const { data, error } = await readAllRows(() => input.supabase
    .from("takeoff_mapping_rules")
    .select(TAKEOFF_MAPPING_RULES_SELECT, { count: "exact" })
    .eq("tenant_id", input.tenantId)
    .eq("is_active", true)
    .order("priority", { ascending: true })
    .order("created_at", { ascending: true }));

  if (error) {
    throw toTakeoffError(
      mapSupabaseError(error, "Impossible de charger les règles de mapping takeoff."),
      {
        fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
        retryable: false,
      }
    );
  }

  return ((data ?? []) as TakeoffMappingRuleRow[]).map((row) =>
    normalizeTakeoffMappingRuleRow(row)
  );
}

export async function listTakeoffMappingRules(): Promise<TakeoffMappingRulesListResponse> {
  const { supabase, tenantId, tenantRole } = await getAuthenticatedContext();
  assertTakeoffMappingRulesAdminRole(tenantRole);

  const { data, error } = await supabase
    .from("takeoff_mapping_rules")
    .select(TAKEOFF_MAPPING_RULES_SELECT)
    .eq("tenant_id", tenantId)
    .order("priority", { ascending: true })
    .order("created_at", { ascending: true });

  if (error) {
    throw mapSupabaseError(
      error,
      "Impossible de charger les règles de mapping takeoff."
    );
  }

  return {
    mapping_rules: ((data ?? []) as TakeoffMappingRuleRow[]).map((row) =>
      normalizeTakeoffMappingRuleRow(row)
    ),
  };
}

export async function createTakeoffMappingRule(
  input: CreateTakeoffMappingRuleInput
): Promise<TakeoffMappingRuleMutationResponse> {
  const { supabase, tenantId, tenantRole, userId } =
    await getAuthenticatedContext();
  assertTakeoffMappingRulesAdminRole(tenantRole);

  assertRegexMatchPatternIsValid(input.match_type, input.match_pattern);

  const insertPayload = buildTakeoffMappingRuleInsertPayload({
    tenantId,
    userId,
    rule: input,
  });

  const { data, error } = await supabase
    .from("takeoff_mapping_rules")
    .insert(insertPayload)
    .select(TAKEOFF_MAPPING_RULES_SELECT)
    .single();

  if (error || !data) {
    if (error) {
      throw mapSupabaseError(
        error,
        "Impossible de créer la règle de mapping takeoff."
      );
    }

    throw badRequest("Impossible de créer la règle de mapping takeoff.");
  }

  return {
    mapping_rule: normalizeTakeoffMappingRuleRow(data as TakeoffMappingRuleRow),
  };
}

export async function updateTakeoffMappingRule(
  ruleId: string,
  input: UpdateTakeoffMappingRuleInput
): Promise<TakeoffMappingRuleMutationResponse> {
  const { supabase, tenantId, tenantRole } = await getAuthenticatedContext();
  assertTakeoffMappingRulesAdminRole(tenantRole);

  const { data: existingRule, error: existingRuleError } = await supabase
    .from("takeoff_mapping_rules")
    .select(TAKEOFF_MAPPING_RULES_SELECT)
    .eq("tenant_id", tenantId)
    .eq("id", ruleId)
    .maybeSingle();

  if (existingRuleError) {
    throw mapSupabaseError(
      existingRuleError,
      "Impossible de charger la règle de mapping takeoff."
    );
  }

  if (!existingRule) {
    throw notFound("Règle de mapping takeoff introuvable.");
  }

  const existing = normalizeTakeoffMappingRuleRow(existingRule as TakeoffMappingRuleRow);

  const nextMatchType = input.match_type ?? existing.match_type;
  const nextMatchPattern = input.match_pattern ?? existing.match_pattern;
  assertRegexMatchPatternIsValid(nextMatchType, nextMatchPattern);

  const payload = buildTakeoffMappingRuleUpdatePayload(input);
  const { data, error } = await supabase
    .from("takeoff_mapping_rules")
    .update(payload)
    .eq("tenant_id", tenantId)
    .eq("id", ruleId)
    .select(TAKEOFF_MAPPING_RULES_SELECT)
    .single();

  if (error || !data) {
    if (error) {
      throw mapSupabaseError(
        error,
        "Impossible de mettre à jour la règle de mapping takeoff."
      );
    }

    throw badRequest("Impossible de mettre à jour la règle de mapping takeoff.");
  }

  return {
    mapping_rule: normalizeTakeoffMappingRuleRow(data as TakeoffMappingRuleRow),
  };
}

export async function deleteTakeoffMappingRule(
  ruleId: string
): Promise<TakeoffMappingRuleDeleteResponse> {
  const { supabase, tenantId, tenantRole } = await getAuthenticatedContext();
  assertTakeoffMappingRulesAdminRole(tenantRole);

  const { data: existingRule, error: existingRuleError } = await supabase
    .from("takeoff_mapping_rules")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("id", ruleId)
    .maybeSingle();

  if (existingRuleError) {
    throw mapSupabaseError(
      existingRuleError,
      "Impossible de charger la règle de mapping takeoff."
    );
  }

  if (!existingRule) {
    throw notFound("Règle de mapping takeoff introuvable.");
  }

  const { error } = await supabase
    .from("takeoff_mapping_rules")
    .delete()
    .eq("tenant_id", tenantId)
    .eq("id", ruleId);

  if (error) {
    throw mapSupabaseError(
      error,
      "Impossible de supprimer la règle de mapping takeoff."
    );
  }

  return {
    deleted: true,
    rule_id: ruleId,
  };
}
