import { briefLotKeyFor, briefLotLabels } from "@/lib/affaires/brief-lots";
import { resolveBriefContext } from "@/lib/affaires/brief-context";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveEstimateEngineVersion } from "@/lib/estimates/calc-engine-version";
import { EstimateEngineUnavailableError, usesPerUnitLabor } from "@/lib/estimates/engine/capabilities";

import {
  normalizeMappedRowsForEstimateCreation,
  sortValidImportFlowLines,
} from "@/lib/affaires/import-flow";
import { fetchMappedRowsForImport } from "@/lib/affaires/import-flow-server";
import { selectInChunks } from "@/lib/supabase/in-chunks";
import {
  normalizeAffaireIntakeExtractedMetadata,
  resolveAffairePreliminaryStructureCapability,
} from "@/lib/affaires/intake";
import {
  readEstimateDraftAiOptions,
  resolveEstimateDraftAi,
  type EstimateDraftAiGeneration,
} from "@/lib/estimates/draft-ai-generation";
import { isEstimateGenerationExecutionLost, mapEstimateGenerationWriteError, withEstimateGenerationExecution } from "@/lib/estimates/generation-execution";
import { getAuthenticatedTenantContext as getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { DEFAULT_TAX_RATE_BP } from "@/lib/estimates/constants";
import {
  assertDraftLockOwnedByCurrentUser,
  assertDraftStatus,
  getVersionAccessOrThrow,
  type VersionAccessQuery,
} from "@/lib/estimates/server-context";
import type { Database, Json } from "@/types/database";

import {
  badRequest,
  conflict,
  mapSupabaseError,
  notFound,
} from "@/lib/http/api-response";
import {
  applyEstimateStructureDraftSchema,
  estimateStructureDraftSourceKindSchema,
  estimateStructureDraftStrategySchema,
  estimateStructureDraftNodeActionSchema,
  estimateStructureDraftApplyModeSchema,
  generateEstimateStructureDraftSchema,
} from "./schemas";
import { assertCanWriteEstimateWorkflows } from "./write-access";
import { getConfidenceLabel, pickStringArray, toJson } from "@/lib/estimates/draft-ai-shared";
import { keepTakeoffProvision } from "@/lib/estimates/takeoff-provision";
import { toNonEmptyString } from "@/lib/value-guards";
import { normalizeSectionTitleKey } from "@/lib/estimates/estimate-structure-draft";

type Supabase = SupabaseClient<Database>;
type JsonRecord = Record<string, unknown>;
type EstimateProjectRow = Database["public"]["Tables"]["estimate_projects"]["Row"];
type EstimateVersionRow = Database["public"]["Tables"]["estimate_versions"]["Row"];
type EstimateItemRow = Database["public"]["Tables"]["estimate_items"]["Row"] & {
  source_provider?: string | null;
  source_job_id?: string | null;
  source_file_name?: string | null;
  source_page?: number | null;
  source_metadata?: Json | null;
  source_extracted_at?: string | null;
};
type EstimateStructureDraftRow =
  Database["public"]["Tables"]["estimate_structure_drafts"]["Row"];
type EstimateStructureDraftNodeRow =
  Database["public"]["Tables"]["estimate_structure_draft_nodes"]["Row"];
type EstimateStructureDraftNodeInsert =
  Database["public"]["Tables"]["estimate_structure_draft_nodes"]["Insert"];
type EstimateStructureDraftApplicationInsert =
  Database["public"]["Tables"]["estimate_structure_draft_applications"]["Insert"];
type EstimateStructureDraftApplyRpcResult =
  Database["public"]["Functions"]["apply_estimate_structure_draft"]["Returns"][number];
type GenerateEstimateStructureDraftInput = z.infer<
  typeof generateEstimateStructureDraftSchema
>;
type ApplyEstimateStructureDraftInput = z.infer<
  typeof applyEstimateStructureDraftSchema
>;
type EstimateStructureDraftStrategy = z.infer<
  typeof estimateStructureDraftStrategySchema
>;
type EstimateStructureDraftNodeAction = z.infer<
  typeof estimateStructureDraftNodeActionSchema
>;
type EstimateStructureDraftApplyMode = z.infer<
  typeof estimateStructureDraftApplyModeSchema
>;
type EstimateStructureDraftSourceKind = z.infer<
  typeof estimateStructureDraftSourceKindSchema
>;

type EmbeddedProjectAccess = Pick<
  EstimateProjectRow,
  | "id"
  | "tenant_id"
  | "user_id"
  | "name"
  | "reference"
  | "client_name"
  | "notes"
  | "is_archived"
>;

type AffaireBriefRow = {
  id: string;
  project_id: string;
  status: string;
  summary: string;
  project_object: string;
  scope: unknown;
  lots: unknown;
  received_pieces: unknown;
  assumptions: unknown;
  vigilance_points: unknown;
  missing_elements: unknown;
};

type AffaireBriefSourceLinkRow = {
  source_document_id: string;
  block_key: string;
  entry_index: number;
  source_file_name: string;
};

type AffaireIntakeDocumentRow = {
  id: string;
  file_name: string;
  document_kind: string;
  upload_status: string;
  classification_status: string;
  document_priority: string | null;
  extracted_metadata: Json | null;
};

type VersionAccessRow = Pick<
  EstimateVersionRow,
  | "id"
  | "project_id"
  | "status"
  | "margin_multiplier"
  | "tax_rate_bp"
  | "updated_at"
  | "calc_engine_version"
> & {
  estimate_projects: EmbeddedProjectAccess | EmbeddedProjectAccess[] | null;
};

export type EstimateStructureDraftSourceSummary = {
  kind: EstimateStructureDraftSourceKind;
  label: string;
  available: boolean;
  used: boolean;
  detail: string | null;
};

export type EstimateStructureDraftEvidenceEntry = {
  type: "dpgf" | "cctp" | "history" | "template" | "assembly" | "brief";
  label: string;
  excerpt: string | null;
};

export type EstimateStructureDraftNodePayload = {
  id: string;
  parent_id: string | null;
  order_index: number;
  hierarchy_level: number;
  label: string;
  normalized_label: string;
  confidence: number;
  confidence_label: "elevee" | "moyenne" | "faible";
  default_action: EstimateStructureDraftNodeAction;
  duplicate_match_item_id: string | null;
  duplicate_match_path: string | null;
  provenance: EstimateStructureDraftEvidenceEntry[];
  facts: string[];
  hypotheses: string[];
  inferences: string[];
  children: EstimateStructureDraftNodePayload[];
};

export type EstimateStructureDraftSummary = {
  root_count: number;
  new_count: number;
  merge_count: number;
  duplicate_count: number;
  low_confidence_count: number;
};

export type EstimateStructureDraftResult = {
  draft_id: string;
  version_id: string;
  strategy: EstimateStructureDraftStrategy;
  sources: EstimateStructureDraftSourceSummary[];
  summary: EstimateStructureDraftSummary;
  nodes: EstimateStructureDraftNodePayload[];
  generated_at: string;
  generation_kind: "model" | "fallback" | null;
};

export type EstimateStructureDraftApplyResult = {
  draft_id: string;
  version_id: string;
  mode: EstimateStructureDraftApplyMode;
  created_count: number;
  merged_count: number;
  skipped_count: number;
  created_item_ids: string[];
  merged_item_ids: string[];
  version: {
    id: string;
    updated_at: string;
  };
};

type EstimateStructureSourceEntry = {
  id: string;
  contextOnly?: boolean;
  kind: EstimateStructureDraftSourceKind;
  type: EstimateStructureDraftEvidenceEntry["type"];
  label: string;
  path: string[];
  excerpt: string | null;
  fact: string;
  hypothesis: string | null;
  inference: string | null;
  weight: number;
};

type EstimateStructurePromptSource = {
  kind: EstimateStructureDraftSourceKind;
  label: string;
  detail: string | null;
  entries: string[];
};

type EstimateStructureDraftGenerationMetadata = {
  model: string | null;
  prompt_version: string;
  used_fallback: boolean;
  billing_source: string | null;
  reasoning_effort: string | null;
  token_count: number | null;
  cost_cents: number | null;
  duration_ms: number | null;
  source_entry_count: number;
  generation_summary: string | null;
  failure_code: string | null;
  failure_message: string | null;
};

type EstimateStructureGeminiNode = {
  label: string;
  confidence: number;
  facts: string[];
  hypotheses: string[];
  inferences: string[];
  provenance: Array<{
    source_kind: EstimateStructureDraftSourceKind;
    label: string;
    excerpt: string | null;
  }>;
  children: EstimateStructureGeminiNode[];
};

type EstimateStructureDraftLoaded = {
  draft: EstimateStructureDraftRow;
  nodes: EstimateStructureDraftNodePayload[];
};

type EstimateStructureExistingSection = Pick<
  EstimateItemRow,
  "id" | "parent_id" | "position" | "title"
> & {
  normalized_label: string;
  hierarchy_level: number;
  path: string;
};

type EstimateStructureDraftNodePayloadFlat = Omit<
  EstimateStructureDraftNodePayload,
  "children"
>;

type EstimateStructureDraftSourceBundle = {
  source_summaries: EstimateStructureDraftSourceSummary[];
  prompt_sources: EstimateStructurePromptSource[];
  source_entries: EstimateStructureSourceEntry[];
};

type MutableExistingSection = EstimateStructureExistingSection;

type EstimateStructureDraftPlannedCreate = {
  id: string;
  parent_id: string | null;
  item_type: "section";
  position: number;
  title: string;
  source_provider: string | null;
  source_job_id: string | null;
  source_file_name: string | null;
  source_page: number | null;
};

type EstimateStructureDraftPlannedUpdate = {
  id: string;
  title: string | null;
  source_provider: string | null;
  source_job_id: string | null;
  source_file_name: string | null;
  source_page: number | null;
};

const ROOT_PARENT_KEY = "__root__";
const ESTIMATE_STRUCTURE_PROVIDER = "ai_structure";
const ESTIMATE_STRUCTURE_SOURCE_FILE_NAME = "Structure IA";
const ESTIMATE_STRUCTURE_PROMPT_VERSION = "est382_structure_draft_v2";
const ESTIMATE_STRUCTURE_MAX_SOURCE_ENTRIES = 80;
const ESTIMATE_STRUCTURE_MAX_CHILDREN = 14;
const ESTIMATE_STRUCTURE_MAX_HIERARCHY_LEVEL = 4;

const EstimateStructureGeminiNodeSchema: z.ZodType<EstimateStructureGeminiNode> =
  z.lazy(() =>
    z.object({
      label: z.string().trim().min(1).max(160),
      confidence: z.number().min(0).max(1),
      facts: z.array(z.string().trim().min(1).max(240)).max(6).default([]),
      hypotheses: z
        .array(z.string().trim().min(1).max(240))
        .max(6)
        .default([]),
      inferences: z
        .array(z.string().trim().min(1).max(240))
        .max(6)
        .default([]),
      provenance: z
        .array(
          z.object({
            source_kind: estimateStructureDraftSourceKindSchema,
            label: z.string().trim().min(1).max(160),
            excerpt: z
              .union([z.string().trim().min(1).max(240), z.null()])
              .default(null),
          })
        )
        .max(6)
        .default([]),
      children: z.array(EstimateStructureGeminiNodeSchema).max(20).default([]),
    })
  );

const EstimateStructureGeminiExchangeSchema = z.object({
  summary: z.union([z.string().trim().min(1).max(400), z.null()]).default(null),
  roots: z.array(EstimateStructureGeminiNodeSchema).min(1).max(24),
});

const STRUCTURE_DRAFT_VERSION_ACCESS: VersionAccessQuery = {
  mode: "owner_or_admin_on_active_project",
  versionColumns: "id, project_id, status, margin_multiplier, tax_rate_bp, updated_at, calc_engine_version",
  projectColumns: "name, reference, client_name, notes",
};

async function fetchEstimateVersionToken(input: {
  supabase: Supabase;
  tenantId: string;
  versionId: string;
}) {
  const { data, error } = await input.supabase
    .from("estimate_versions")
    .select("id, updated_at")
    .eq("id", input.versionId)
    .eq("tenant_id", input.tenantId)
    .single();

  if (error || !data) {
    if (error) {
      throw mapSupabaseError(error, "Impossible de récupérer le jeton de version.");
    }

    throw badRequest("Impossible de récupérer le jeton de version.");
  }

  return data;
}

function clampConfidence(value: number) {
  if (!Number.isFinite(value)) return 0.35;
  return Math.max(0, Math.min(1, Number(value)));
}

function pickAffaireBriefTextArray(value: unknown, limit: number) {
  return pickStringArray(value).slice(0, limit);
}

function normalizeEvidenceEntries(value: unknown): EstimateStructureDraftEvidenceEntry[] {
  if (!Array.isArray(value)) return [];

  return value
    .map((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        return null;
      }

      const record = entry as JsonRecord;
      const type =
        typeof record.type === "string" ? record.type.trim().toLowerCase() : null;
      const label =
        typeof record.label === "string" ? record.label.trim() : "";
      const excerpt =
        typeof record.excerpt === "string" ? record.excerpt.trim() : null;

      if (
        !type ||
        !label ||
        (type !== "dpgf" &&
          type !== "cctp" &&
          type !== "history" &&
          type !== "template" &&
          type !== "assembly" &&
          type !== "brief")
      ) {
        return null;
      }

      return {
        type,
        label,
        excerpt: excerpt && excerpt.length > 0 ? excerpt : null,
      } satisfies EstimateStructureDraftEvidenceEntry;
    })
    .filter(
      (entry): entry is EstimateStructureDraftEvidenceEntry => entry !== null
    );
}

function normalizeSourceSummaries(
  value: unknown
): EstimateStructureDraftSourceSummary[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        return null;
      }

      const record = entry as JsonRecord;
      const kind =
        typeof record.kind === "string" ? record.kind.trim() : null;
      const label =
        typeof record.label === "string" ? record.label.trim() : "";

      if (!kind || !label) {
        return null;
      }

      const parsedKind = estimateStructureDraftSourceKindSchema.safeParse(kind);
      if (!parsedKind.success) {
        return null;
      }

      return {
        kind: parsedKind.data,
        label,
        available: Boolean(record.available),
        used: Boolean(record.used),
        detail:
          typeof record.detail === "string" && record.detail.trim().length > 0
            ? record.detail.trim()
            : null,
      } satisfies EstimateStructureDraftSourceSummary;
    })
    .filter(
      (entry): entry is EstimateStructureDraftSourceSummary => entry !== null
    );
}

function normalizeDraftSummary(value: unknown): EstimateStructureDraftSummary {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {
      root_count: 0,
      new_count: 0,
      merge_count: 0,
      duplicate_count: 0,
      low_confidence_count: 0,
    };
  }

  const record = value as JsonRecord;
  const toCount = (field: string) => {
    const candidate = record[field];
    if (typeof candidate === "number" && Number.isFinite(candidate)) {
      return Math.max(0, Math.trunc(candidate));
    }
    return 0;
  };

  return {
    root_count: toCount("root_count"),
    new_count: toCount("new_count"),
    merge_count: toCount("merge_count"),
    duplicate_count: toCount("duplicate_count"),
    low_confidence_count: toCount("low_confidence_count"),
  };
}

function buildDraftSummary(
  nodes: EstimateStructureDraftNodePayload[]
): EstimateStructureDraftSummary {
  const flat = flattenDraftNodes(nodes);

  return {
    root_count: nodes.length,
    new_count: flat.filter((node) => node.default_action === "create").length,
    merge_count: flat.filter((node) => node.default_action === "merge").length,
    duplicate_count: flat.filter((node) => node.duplicate_match_item_id !== null)
      .length,
    low_confidence_count: flat.filter((node) => node.confidence < 0.55).length,
  };
}

function flattenDraftNodes(
  nodes: EstimateStructureDraftNodePayload[]
): EstimateStructureDraftNodePayloadFlat[] {
  const flattened: EstimateStructureDraftNodePayloadFlat[] = [];

  const visit = (node: EstimateStructureDraftNodePayload) => {
    flattened.push({
      id: node.id,
      parent_id: node.parent_id,
      order_index: node.order_index,
      hierarchy_level: node.hierarchy_level,
      label: node.label,
      normalized_label: node.normalized_label,
      confidence: node.confidence,
      confidence_label: node.confidence_label,
      default_action: node.default_action,
      duplicate_match_item_id: node.duplicate_match_item_id,
      duplicate_match_path: node.duplicate_match_path,
      provenance: node.provenance,
      facts: node.facts,
      hypotheses: node.hypotheses,
      inferences: node.inferences,
    });
    node.children.forEach(visit);
  };

  nodes.forEach(visit);
  return flattened;
}

function rebuildDraftNodes(
  rows: EstimateStructureDraftNodePayloadFlat[]
): EstimateStructureDraftNodePayload[] {
  const byId = new Map<string, EstimateStructureDraftNodePayload>();
  const roots: EstimateStructureDraftNodePayload[] = [];

  rows.forEach((row) => {
    byId.set(row.id, {
      ...row,
      children: [],
    });
  });

  rows.forEach((row) => {
    const current = byId.get(row.id);
    if (!current) return;

    if (!row.parent_id) {
      roots.push(current);
      return;
    }

    const parent = byId.get(row.parent_id);
    if (!parent) {
      roots.push(current);
      return;
    }

    parent.children.push(current);
  });

  const sortNodes = (items: EstimateStructureDraftNodePayload[]) => {
    items.sort((left, right) => {
      if (left.order_index !== right.order_index) {
        return left.order_index - right.order_index;
      }

      return left.label.localeCompare(right.label, "fr");
    });
    items.forEach((item) => sortNodes(item.children));
  };

  sortNodes(roots);
  return roots;
}

function buildExistingSections(
  items: EstimateItemRow[]
): MutableExistingSection[] {
  const sections = items
    .filter((item) => item.item_type === "section")
    .map((item) => ({
      id: item.id,
      parent_id: item.parent_id,
      position: item.position,
      title: item.title,
      normalized_label: normalizeSectionTitleKey(item.title),
      hierarchy_level: 1,
      path: toNonEmptyString(item.title) ?? "Section",
    }));

  const byParent = new Map<string, MutableExistingSection[]>();
  sections.forEach((section) => {
    const key = section.parent_id ?? ROOT_PARENT_KEY;
    const current = byParent.get(key);
    if (current) {
      current.push(section);
      return;
    }

    byParent.set(key, [section]);
  });

  const visit = (
    parentId: string | null,
    level: number,
    parentPath: string | null
  ) => {
    const key = parentId ?? ROOT_PARENT_KEY;
    const siblings = byParent.get(key) ?? [];
    siblings
      .sort((left, right) => left.position - right.position)
      .forEach((section) => {
        const label = toNonEmptyString(section.title) ?? "Section";
        section.hierarchy_level = level;
        section.path = parentPath ? `${parentPath} > ${label}` : label;
        section.normalized_label = normalizeSectionTitleKey(label);
        visit(section.id, level + 1, section.path);
      });
  };

  visit(null, 1, null);
  return sections;
}

function buildExistingSectionsByParent(
  sections: MutableExistingSection[]
): Map<string, MutableExistingSection[]> {
  const byParent = new Map<string, MutableExistingSection[]>();

  sections.forEach((section) => {
    const key = section.parent_id ?? ROOT_PARENT_KEY;
    const current = byParent.get(key);
    if (current) {
      current.push(section);
      return;
    }

    byParent.set(key, [section]);
  });

  byParent.forEach((siblings) => {
    siblings.sort((left, right) => left.position - right.position);
  });

  return byParent;
}

function truncatePath(path: string[]) {
  return path
    .map((segment) => toNonEmptyString(segment))
    .filter((segment): segment is string => segment !== null)
    .slice(0, ESTIMATE_STRUCTURE_MAX_HIERARCHY_LEVEL);
}

function buildPathKey(path: string[]) {
  return truncatePath(path).map((segment) => normalizeSectionTitleKey(segment)).join(">");
}

export function inferDpgfPath(title: string) {
  const normalized = title
    .replace(/[|;]+/g, " / ")
    .replace(/[–—]+/g, " - ")
    .replace(/\s+/g, " ")
    .trim();

  const explicitParts = normalized
    .split(/\s*(?:>|\/|:| - )\s*/g)
    .map((part) => toNonEmptyString(part))
    .filter((part): part is string => part !== null);

  if (explicitParts.length >= 2) {
    return truncatePath(explicitParts);
  }

  const words = normalized
    .split(/\s+/g)
    .map((part) => part.trim())
    .filter((part) => part.length > 1);

  if (words.length >= 4) {
    return truncatePath([
      words.slice(0, 2).join(" "),
      normalized,
    ]);
  }

  return truncatePath([normalized]);
}

function parseProjectNotesPaths(notes: string) {
  const normalized = notes
    .split(/\r?\n+/g)
    .flatMap((line) => line.split(/[;•]/g))
    .map((line) =>
      line
        .replace(/^\s*[-*]\s*/, "")
        .replace(/^\s*\d+[.)]\s*/, "")
        .trim()
    )
    .filter((line) => line.length >= 4);

  return normalized.slice(0, 20).map((line) => {
    const parts = line
      .split(/\s*(?:>|\/|→)\s*/g)
      .map((part) => toNonEmptyString(part))
      .filter((part): part is string => part !== null);

    return truncatePath(parts.length > 0 ? parts : [line]);
  });
}

function toEvidenceType(
  kind: EstimateStructureDraftSourceKind
): EstimateStructureDraftEvidenceEntry["type"] {
  switch (kind) {
    case "linked_dpgf":
      return "dpgf";
    case "primary_cctp":
      return "cctp";
    case "historical_versions":
      return "history";
    case "template_library":
      return "template";
    case "assembly_library":
      return "assembly";
    case "project_notes":
    case "confirmed_brief":
      return "brief";
    default:
      return "brief";
  }
}

function buildPromptSources(
  sourceSummaries: EstimateStructureDraftSourceSummary[],
  sourceEntries: EstimateStructureSourceEntry[]
): EstimateStructurePromptSource[] {
  return sourceSummaries
    .filter((source) => source.available)
    .map((source) => ({
      kind: source.kind,
      label: source.label,
      detail: source.detail,
      entries: sourceEntries
        .filter((entry) => entry.kind === source.kind)
        .slice(0, 12)
        .map((entry) => {
          const path = entry.contextOnly
            ? "Contexte interne, à exclure des intitulés · " + entry.path.join(" > ").replace(/\s*\n\s*/g, " · ")
            : entry.path.join(" > ");
          return entry.excerpt ? path + " :: " + entry.excerpt : path;
        }),
    }));
}

const ESTIMATE_STRUCTURE_STRONG_SIGNAL_SOURCE_KINDS = new Set<
  EstimateStructureDraftSourceKind
>([
  "linked_dpgf",
  "primary_cctp",
  "historical_versions",
  "template_library",
  "project_notes",
  "confirmed_brief",
]);

const ESTIMATE_STRUCTURE_WEAK_SIGNAL_HYPOTHESIS =
  "Contexte pauvre: suggestion derivee surtout de la bibliotheque d'ouvrages, à confirmer humainement.";
const ESTIMATE_STRUCTURE_WEAK_SIGNAL_INFERENCE =
  "Aucune source métier forte ne rend ce lot defendable par défaut dans cette preview.";

export function isAssemblyOnlyWeakSignalMode(
  sourceSummaries: EstimateStructureDraftSourceSummary[]
) {
  const usedKinds = sourceSummaries
    .filter((source) => source.used)
    .map((source) => source.kind);

  if (usedKinds.length === 0) {
    return false;
  }

  const hasStrongUsedSource = usedKinds.some((kind) =>
    ESTIMATE_STRUCTURE_STRONG_SIGNAL_SOURCE_KINDS.has(kind)
  );

  return !hasStrongUsedSource && usedKinds.every((kind) => kind === "assembly_library");
}

function appendDistinctEntry(entries: string[], entry: string) {
  if (entries.includes(entry)) {
    return entries.slice(0, 4);
  }

  return [...entries, entry].slice(0, 4);
}

function isAssemblyOnlyDraftNode(node: EstimateStructureDraftNodePayload) {
  return (
    node.provenance.length > 0 &&
    node.provenance.every((entry) => entry.type === "assembly")
  );
}

export function deprioritizeAssemblyOnlyWeakSignalNodes(
  nodes: EstimateStructureDraftNodePayload[]
) {
  const visit = (
    node: EstimateStructureDraftNodePayload
  ): EstimateStructureDraftNodePayload => {
    const children = node.children.map((child) => visit(child));
    const shouldDeprioritize =
      isAssemblyOnlyDraftNode(node) &&
      node.default_action === "create" &&
      node.duplicate_match_item_id === null;
    const confidence = shouldDeprioritize
      ? clampConfidence(Math.min(node.confidence, 0.49))
      : node.confidence;

    return {
      ...node,
      confidence,
      confidence_label: getConfidenceLabel(confidence),
      default_action: shouldDeprioritize ? "skip" : node.default_action,
      hypotheses: shouldDeprioritize
        ? appendDistinctEntry(node.hypotheses, ESTIMATE_STRUCTURE_WEAK_SIGNAL_HYPOTHESIS)
        : node.hypotheses,
      inferences: shouldDeprioritize
        ? appendDistinctEntry(node.inferences, ESTIMATE_STRUCTURE_WEAK_SIGNAL_INFERENCE)
        : node.inferences,
      children,
    };
  };

  return nodes.map((node) => visit(node));
}

function hasDefendableRootSuggestions(nodes: EstimateStructureDraftNodePayload[]) {
  return nodes.some((node) => node.default_action !== "skip");
}

function buildHeuristicNodes(
  sourceEntries: EstimateStructureSourceEntry[]
): EstimateStructureDraftNodePayload[] {
  type CandidateNode = {
    label: string;
    normalized_label: string;
    entries: EstimateStructureSourceEntry[];
    children: Map<string, CandidateNode>;
  };

  const roots = new Map<string, CandidateNode>();

  const ensureNode = (
    siblings: Map<string, CandidateNode>,
    label: string
  ): CandidateNode => {
    const normalized = normalizeSectionTitleKey(label);
    const existing = siblings.get(normalized);
    if (existing) {
      return existing;
    }

    const created: CandidateNode = {
      label,
      normalized_label: normalized,
      entries: [],
      children: new Map(),
    };
    siblings.set(normalized, created);
    return created;
  };

  sourceEntries.forEach((entry) => {
    const path = truncatePath(entry.path);
    if (path.length === 0) {
      return;
    }

    let siblings = roots;
    path.forEach((segment) => {
      const node = ensureNode(siblings, segment);
      node.entries.push(entry);
      siblings = node.children;
    });
  });

  const toNodePayload = (
    candidate: CandidateNode,
    hierarchyLevel: number,
    parentId: string | null,
    orderIndex: number
  ): EstimateStructureDraftNodePayload => {
    const distinctKinds = new Set(candidate.entries.map((entry) => entry.kind)).size;
    const totalWeight = candidate.entries.reduce((sum, entry) => sum + entry.weight, 0);
    const confidence = clampConfidence(
      Math.min(
        0.92,
        0.35 +
          distinctKinds * 0.16 +
          Math.min(0.25, totalWeight / 20) +
          (hierarchyLevel === 1 ? 0.08 : 0)
      )
    );
    const groupedFacts = Array.from(
      new Set(candidate.entries.map((entry) => entry.fact))
    ).slice(0, 4);
    const groupedHypotheses = Array.from(
      new Set(
        candidate.entries
          .map((entry) => entry.hypothesis)
          .filter((value): value is string => Boolean(value))
      )
    ).slice(0, 4);
    const groupedInferences = Array.from(
      new Set(
        candidate.entries
          .map((entry) => entry.inference)
          .filter((value): value is string => Boolean(value))
      )
    ).slice(0, 4);
    const provenance = Array.from(
      new Map(
        candidate.entries.map((entry) => [
          `${entry.kind}::${entry.label}::${entry.excerpt ?? ""}`,
          {
            type: entry.type,
            label: entry.label,
            excerpt: entry.excerpt,
          } satisfies EstimateStructureDraftEvidenceEntry,
        ])
      ).values()
    ).slice(0, 5);

    const children = Array.from(candidate.children.values())
      .sort((left, right) => {
        const leftWeight = left.entries.reduce((sum, entry) => sum + entry.weight, 0);
        const rightWeight = right.entries.reduce((sum, entry) => sum + entry.weight, 0);
        if (leftWeight !== rightWeight) {
          return rightWeight - leftWeight;
        }

        return left.label.localeCompare(right.label, "fr");
      })
      .slice(0, ESTIMATE_STRUCTURE_MAX_CHILDREN)
      .map((child, index) =>
        toNodePayload(child, hierarchyLevel + 1, null, index)
      );

    return {
      id: randomUUID(),
      parent_id: parentId,
      order_index: orderIndex,
      hierarchy_level: hierarchyLevel,
      label: candidate.label,
      normalized_label: candidate.normalized_label,
      confidence,
      confidence_label: getConfidenceLabel(confidence),
      default_action: "create",
      duplicate_match_item_id: null,
      duplicate_match_path: null,
      provenance,
      facts: groupedFacts,
      hypotheses: groupedHypotheses,
      inferences:
        groupedInferences.length > 0
          ? groupedInferences
          : [`Titre consolide à partir de ${candidate.entries.length} source(s).`],
      children,
    };
  };

  return Array.from(roots.values())
    .sort((left, right) => {
      const leftWeight = left.entries.reduce((sum, entry) => sum + entry.weight, 0);
      const rightWeight = right.entries.reduce((sum, entry) => sum + entry.weight, 0);
      if (leftWeight !== rightWeight) {
        return rightWeight - leftWeight;
      }

      return left.label.localeCompare(right.label, "fr");
    })
    .slice(0, ESTIMATE_STRUCTURE_MAX_CHILDREN)
    .map((candidate, index) => toNodePayload(candidate, 1, null, index))
    .map((node) => assignParentIds(node, null));
}

function assignParentIds(
  node: EstimateStructureDraftNodePayload,
  parentId: string | null
): EstimateStructureDraftNodePayload {
  const assignedId = randomUUID();
  return {
    ...node,
    id: assignedId,
    parent_id: parentId,
    children: node.children.map((child, index) =>
      assignParentIds(
        {
          ...child,
          order_index: index,
        },
        assignedId
      )
    ),
  };
}

function buildHeuristicLookup(
  nodes: EstimateStructureDraftNodePayload[]
): Map<string, EstimateStructureDraftNodePayload> {
  const lookup = new Map<string, EstimateStructureDraftNodePayload>();

  const visit = (node: EstimateStructureDraftNodePayload, path: string[]) => {
    const nextPath = [...path, node.label];
    lookup.set(buildPathKey(nextPath), node);
    node.children.forEach((child) => visit(child, nextPath));
  };

  nodes.forEach((node) => visit(node, []));
  return lookup;
}

function mergeGeminiNodesWithHeuristic(input: {
  nodes: EstimateStructureGeminiNode[];
  heuristicLookup: Map<string, EstimateStructureDraftNodePayload>;
}): EstimateStructureDraftNodePayload[] {
  const visit = (
    node: EstimateStructureGeminiNode,
    path: string[],
    parentId: string | null,
    orderIndex: number,
    hierarchyLevel: number
  ): EstimateStructureDraftNodePayload | null => {
    const label = toNonEmptyString(node.label);
    if (!label) {
      return null;
    }

    const nextPath = [...path, label];
    const heuristic = input.heuristicLookup.get(buildPathKey(nextPath));
    const confidence = clampConfidence(
      heuristic
        ? (clampConfidence(node.confidence) + heuristic.confidence) / 2
        : clampConfidence(node.confidence)
    );
    const facts =
      node.facts.length > 0 ? node.facts.slice(0, 4) : heuristic?.facts ?? [];
    const hypotheses =
      node.hypotheses.length > 0
        ? node.hypotheses.slice(0, 4)
        : heuristic?.hypotheses ?? [];
    const inferences =
      node.inferences.length > 0
        ? node.inferences.slice(0, 4)
        : heuristic?.inferences ?? [];
    const provenance =
      node.provenance.length > 0
        ? node.provenance.map((entry) => ({
            type: toEvidenceType(entry.source_kind),
            label: entry.label,
            excerpt: entry.excerpt,
          }))
        : heuristic?.provenance ?? [];

    const payload: EstimateStructureDraftNodePayload = {
      id: randomUUID(),
      parent_id: parentId,
      order_index: orderIndex,
      hierarchy_level: hierarchyLevel,
      label,
      normalized_label: normalizeSectionTitleKey(label),
      confidence,
      confidence_label: getConfidenceLabel(confidence),
      default_action: "create",
      duplicate_match_item_id: null,
      duplicate_match_path: null,
      provenance,
      facts,
      hypotheses,
      inferences,
      children: [],
    };

    const children = node.children
      .slice(0, ESTIMATE_STRUCTURE_MAX_CHILDREN)
      .map((child, index) =>
        visit(child, nextPath, payload.id, index, hierarchyLevel + 1)
      )
      .filter((child): child is EstimateStructureDraftNodePayload => child !== null);

    payload.children = dedupeSiblingNodes(children);
    return payload;
  };

  return dedupeSiblingNodes(
    input.nodes
      .slice(0, ESTIMATE_STRUCTURE_MAX_CHILDREN)
      .map((node, index) => visit(node, [], null, index, 1))
      .filter((node): node is EstimateStructureDraftNodePayload => node !== null)
  );
}

function dedupeSiblingNodes(
  nodes: EstimateStructureDraftNodePayload[]
): EstimateStructureDraftNodePayload[] {
  const byKey = new Map<string, EstimateStructureDraftNodePayload>();

  nodes.forEach((node) => {
    const key = node.normalized_label;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, node);
      return;
    }

    const mergedFacts = Array.from(new Set([...existing.facts, ...node.facts])).slice(
      0,
      4
    );
    const mergedHypotheses = Array.from(
      new Set([...existing.hypotheses, ...node.hypotheses])
    ).slice(0, 4);
    const mergedInferences = Array.from(
      new Set([...existing.inferences, ...node.inferences])
    ).slice(0, 4);
    const mergedProvenance = Array.from(
      new Map(
        [...existing.provenance, ...node.provenance].map((entry) => [
          `${entry.type}::${entry.label}::${entry.excerpt ?? ""}`,
          entry,
        ])
      ).values()
    ).slice(0, 5);

    existing.confidence = clampConfidence(
      Math.max(existing.confidence, node.confidence)
    );
    existing.confidence_label = getConfidenceLabel(existing.confidence);
    existing.facts = mergedFacts;
    existing.hypotheses = mergedHypotheses;
    existing.inferences = mergedInferences;
    existing.provenance = mergedProvenance;
    existing.children = dedupeSiblingNodes([...existing.children, ...node.children]);
  });

  return Array.from(byKey.values()).map((node, index) => ({
    ...node,
    order_index: index,
  }));
}

function annotateNodesAgainstExistingSections(input: {
  nodes: EstimateStructureDraftNodePayload[];
  existingSectionsByParent: Map<string, MutableExistingSection[]>;
}) {
  const visit = (
    node: EstimateStructureDraftNodePayload,
    matchParentId: string | null | undefined
  ): EstimateStructureDraftNodePayload => {
    const canMatch = matchParentId !== undefined;
    const siblings = canMatch
      ? input.existingSectionsByParent.get(matchParentId ?? ROOT_PARENT_KEY) ?? []
      : [];
    const match = siblings.find(
      (candidate) =>
        candidate.normalized_label === node.normalized_label &&
        candidate.hierarchy_level === node.hierarchy_level
    );

    const childrenParentId = match ? match.id : undefined;

    return {
      ...node,
      default_action: match ? "merge" : "create",
      duplicate_match_item_id: match?.id ?? null,
      duplicate_match_path: match?.path ?? null,
      children: node.children.map((child) => visit(child, childrenParentId)),
    };
  };

  return input.nodes.map((node) => visit(node, null));
}

async function loadLatestLinkedDpgfImportForProject(input: {
  supabase: Supabase;
  tenantId: string;
  projectId: string;
}) {
  const { data, error } = await input.supabase
    .from("dpgf_imports")
    .select("id, filename, status, created_at, parse_mode, row_count")
    .eq("tenant_id", input.tenantId)
    .eq("project_id", input.projectId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw mapSupabaseError(error, "Impossible de charger la source DPGF liée.");
  }

  return (data ?? null) as
    | {
        id: string;
        filename: string;
        status: string;
        created_at: string;
        parse_mode: string;
        row_count: number | null;
      }
    | null;
}

type StructureDraftSource = {
  summary: EstimateStructureDraftSourceSummary;
  entries: EstimateStructureSourceEntry[];
};

type LinkedDpgfImport = NonNullable<
  Awaited<ReturnType<typeof loadLatestLinkedDpgfImportForProject>>
>;

type HistoryVersionRow = {
  id: string;
  version_number: number;
  title: string | null;
};

type LibraryRow = {
  id: string;
  name: string;
  description: string | null;
};

type HistorySectionRow = {
  id: string;
  version_id: string;
  parent_id: string | null;
  item_type: string;
  title: string;
  position: number;
};

type TemplateSectionRow = {
  id: string;
  template_id: string;
  parent_id: string | null;
  item_type: string;
  title: string;
  position: number;
};

const CONFIRMED_BRIEF_LIST_BLOCKS = [
  { blockKey: "scope", limit: 8 },
  { blockKey: "lots", limit: 12 },
  { blockKey: "received_pieces", limit: 12 },
  { blockKey: "assumptions", limit: 8 },
  { blockKey: "vigilance_points", limit: 8 },
  { blockKey: "missing_elements", limit: 8 },
] as const satisfies ReadonlyArray<{ blockKey: keyof AffaireBriefRow; limit: number }>;

function unavailableSource(
  kind: EstimateStructureDraftSourceSummary["kind"],
  label: string,
  detail: string
): StructureDraftSource {
  return {
    summary: { kind, label, available: false, used: false, detail },
    entries: [],
  };
}

async function loadLinkedImportHistoryVersionsAndLibraries(input: {
  supabase: Supabase;
  tenantId: string;
  projectId: string;
  versionId: string;
}) {
  const { supabase, tenantId, projectId, versionId } = input;
  const [
    latestLinkedImport,
    historyVersionsResult,
    templatesResult,
    assembliesResult,
  ] = await Promise.all([
    loadLatestLinkedDpgfImportForProject({
      supabase,
      tenantId,
      projectId,
    }),
    supabase
      .from("estimate_versions")
      .select("id, version_number, title")
      .eq("tenant_id", tenantId)
      .eq("project_id", projectId)
      .neq("id", versionId)
      .order("version_number", { ascending: false })
      .limit(5),
    supabase
      .from("estimate_templates")
      .select("id, name, description, updated_at")
      .eq("tenant_id", tenantId)
      .order("updated_at", { ascending: false })
      .limit(10),
    supabase
      .from("estimate_assemblies")
      .select("id, name, description, updated_at")
      .in("review_state", ["legacy", "validated"])
      .eq("tenant_id", tenantId)
      .order("updated_at", { ascending: false })
      .limit(12),
  ]);

  if (historyVersionsResult.error) {
    throw mapSupabaseError(
      historyVersionsResult.error,
      "Impossible de charger les historiques de structure."
    );
  }
  if (templatesResult.error) {
    throw mapSupabaseError(
      templatesResult.error,
      "Impossible de charger la bibliotheque de templates."
    );
  }
  if (assembliesResult.error) {
    throw mapSupabaseError(
      assembliesResult.error,
      "Impossible de charger la bibliotheque d'ouvrages."
    );
  }

  return {
    latestLinkedImport,
    historyVersions: (historyVersionsResult.data ?? []) as HistoryVersionRow[],
    templateRows: (templatesResult.data ?? []) as LibraryRow[],
    assemblyRows: (assembliesResult.data ?? []) as LibraryRow[],
  };
}

async function loadHistoryAndTemplateSectionsWithImportRows(input: {
  supabase: Supabase;
  tenantId: string;
  latestLinkedImport: LinkedDpgfImport | null;
  historyVersionIds: string[];
  templateIds: string[];
}) {
  const { supabase, tenantId, latestLinkedImport, historyVersionIds, templateIds } = input;
  const [
    historyItemsResult,
    templateItemsResult,
    linkedImportRows,
  ] = await Promise.all([
    historyVersionIds.length > 0
      ? readAllRowsInChunks(historyVersionIds, (pageIds) => supabase
          .from("estimate_items")
          .select("id, version_id, parent_id, item_type, title, position", { count: "exact" })
          .eq("tenant_id", tenantId)
          .eq("item_type", "section")
          .in("version_id", pageIds))
      : Promise.resolve({ data: [], error: null }),
    templateIds.length > 0
      ? readAllRowsInChunks(templateIds, (pageIds) => supabase
          .from("estimate_template_items")
          .select("id, template_id, parent_id, item_type, title, position", { count: "exact" })
          .eq("tenant_id", tenantId)
          .eq("item_type", "section")
          .in("template_id", pageIds))
      : Promise.resolve({ data: [], error: null }),
    latestLinkedImport
      ? fetchMappedRowsForImport({
          supabase,
          importId: latestLinkedImport.id,
          tenantId,
        }).catch(() => [])
      : Promise.resolve([]),
  ]);

  if ("error" in historyItemsResult && historyItemsResult.error) {
    throw mapSupabaseError(
      historyItemsResult.error,
      "Impossible de charger les sections historiques."
    );
  }
  if ("error" in templateItemsResult && templateItemsResult.error) {
    throw mapSupabaseError(
      templateItemsResult.error,
      "Impossible de charger les sections templates."
    );
  }

  return {
    historyItems: (historyItemsResult.data ?? []) as HistorySectionRow[],
    templateItems: (templateItemsResult.data ?? []) as TemplateSectionRow[],
    linkedImportRows,
  };
}

function groupSectionsByOwner<T extends { id: string }>(
  items: T[],
  ownerId: (item: T) => string
) {
  const itemsByOwner = new Map<string, EstimateItemRow[]>();
  items.forEach((item) => {
    const current = itemsByOwner.get(ownerId(item));
    if (current) {
      current.push(item as unknown as EstimateItemRow);
      return;
    }

    itemsByOwner.set(ownerId(item), [item as unknown as EstimateItemRow]);
  });
  return itemsByOwner;
}

function buildLinkedDpgfSource(input: {
  latestLinkedImport: LinkedDpgfImport | null;
  linkedImportRows: Awaited<ReturnType<typeof fetchMappedRowsForImport>>;
  version: VersionAccessRow;
}): StructureDraftSource {
  const { latestLinkedImport, linkedImportRows, version } = input;
  if (!latestLinkedImport) {
    return unavailableSource("linked_dpgf", "DPGF lie", "Aucun DPGF lie disponible.");
  }

  const normalized = normalizeMappedRowsForEstimateCreation(linkedImportRows, {
    marginMultiplier:
      typeof version.margin_multiplier === "number"
        ? version.margin_multiplier
        : 1,
    defaultTaxRateBp:
      typeof version.tax_rate_bp === "number" ? version.tax_rate_bp : DEFAULT_TAX_RATE_BP,
  });
  const validLines = sortValidImportFlowLines(normalized.validLines).slice(0, 40);
  const entries: EstimateStructureSourceEntry[] = [];

  validLines.forEach((line, index) => {
    const path = inferDpgfPath(line.title);
    if (path.length === 0) return;
    entries.push({
      id: `dpgf-${index}-${line.mappedRowId}`,
      kind: "linked_dpgf",
      type: "dpgf",
      label: latestLinkedImport.filename,
      path,
      excerpt: line.title,
      fact: `Ligne DPGF détectée: ${line.title}`,
      hypothesis:
        path.length > 1
          ? "Chapitrage propose à partir du libelle DPGF."
          : null,
      inference:
        path.length > 1
          ? `Sous-structure deduite depuis "${line.title}".`
          : null,
      weight: 1.1,
    });
  });

  return {
    summary: {
      kind: "linked_dpgf",
      label: "DPGF lie",
      available: true,
      used: validLines.length > 0,
      detail: `${latestLinkedImport.filename} · ${validLines.length} ligne(s) retenue(s)`,
    },
    entries,
  };
}

function buildHistoricalVersionsSource(input: {
  historyVersions: HistoryVersionRow[];
  historyItems: HistorySectionRow[];
}): StructureDraftSource {
  const { historyVersions, historyItems } = input;
  if (historyVersions.length === 0) {
    return unavailableSource(
      "historical_versions",
      "Versions historiques",
      "Aucun historique exploitable."
    );
  }

  const itemsByVersion = groupSectionsByOwner(historyItems, (item) => item.version_id);
  const entries: EstimateStructureSourceEntry[] = [];

  historyVersions.forEach((historyVersion) => {
    const versionItems = itemsByVersion.get(historyVersion.id) ?? [];
    const existingSections = buildExistingSections(versionItems);
    existingSections.forEach((section) => {
      entries.push({
        id: `history-${historyVersion.id}-${section.id}`,
        kind: "historical_versions",
        type: "history",
        label: `V${historyVersion.version_number}`,
        path: section.path.split(" > "),
        excerpt: historyVersion.title ?? null,
        fact: `Observe dans V${historyVersion.version_number}: ${section.path}`,
        hypothesis: null,
        inference: "Structure historisee sur une version précédente.",
        weight: 1.6,
      });
    });
  });

  return {
    summary: {
      kind: "historical_versions",
      label: "Versions historiques",
      available: true,
      used: historyItems.length > 0,
      detail: `${historyVersions.length} version(s) analysee(s)`,
    },
    entries,
  };
}

function buildTemplateLibrarySource(input: {
  templateRows: LibraryRow[];
  templateItems: TemplateSectionRow[];
}): StructureDraftSource {
  const { templateRows, templateItems } = input;
  if (templateRows.length === 0) {
    return unavailableSource(
      "template_library",
      "Bibliotheque templates",
      "Aucun template disponible."
    );
  }

  const itemsByTemplate = groupSectionsByOwner(templateItems, (item) => item.template_id);
  const entries: EstimateStructureSourceEntry[] = [];

  templateRows.forEach((template) => {
    const templateItemsForId = itemsByTemplate.get(template.id) ?? [];
    buildExistingSections(templateItemsForId).forEach((section) => {
      entries.push({
        id: `template-${template.id}-${section.id}`,
        kind: "template_library",
        type: "template",
        label: template.name,
        path: section.path.split(" > "),
        excerpt: template.description,
        fact: `Template "${template.name}" contient ${section.path}`,
        hypothesis: null,
        inference: "Structure standardisee issue de la bibliotheque.",
        weight: 1.35,
      });
    });
  });

  return {
    summary: {
      kind: "template_library",
      label: "Bibliotheque templates",
      available: true,
      used: templateItems.length > 0,
      detail: `${templateRows.length} template(s) pris en compte`,
    },
    entries,
  };
}

function buildAssemblyLibrarySource(assemblyRows: LibraryRow[]): StructureDraftSource {
  if (assemblyRows.length === 0) {
    return unavailableSource(
      "assembly_library",
      "Bibliotheque ouvrages",
      "Aucun ouvrage disponible."
    );
  }

  const entries: EstimateStructureSourceEntry[] = [];
  assemblyRows.forEach((assembly, index) => {
    const label = toNonEmptyString(assembly.name);
    if (!label) return;
    entries.push({
      id: `assembly-${assembly.id}-${index}`,
      kind: "assembly_library",
      type: "assembly",
      label,
      path: truncatePath([label]),
      excerpt: assembly.description,
      fact: `Ouvrage disponible: ${label}`,
      hypothesis: "L'ouvrage peut constituer un lot autonome ou un sous-chapitre.",
      inference: "Regroupement propose à partir du catalogue d'ouvrages.",
      weight: 0.85,
    });
  });

  return {
    summary: {
      kind: "assembly_library",
      label: "Bibliotheque ouvrages",
      available: true,
      used: assemblyRows.length > 0,
      detail: `${assemblyRows.length} ouvrage(s) explores`,
    },
    entries,
  };
}

async function loadConfirmedBriefAndClassifiedCctpDocuments(input: {
  supabase: Supabase;
  tenantId: string;
  projectId: string;
}) {
  const { supabase, tenantId, projectId } = input;
  const [
    confirmedBriefResult,
    primaryCctpDocumentsResult,
  ] = await Promise.all([
    supabase
      .from("affaire_briefs" as never)
      .select(
        "id, project_id, status, summary, project_object, generation_metadata, scope, lots, received_pieces, assumptions, vigilance_points, missing_elements" as never
      )
      .eq("project_id", projectId)
      .eq("status", "confirme")
      .maybeSingle(),
    readAllRows(() => supabase
      .from("affaire_intake_documents" as never)
      .select(
        "id, file_name, document_kind, upload_status, classification_status, document_priority, extracted_metadata" as never,
        { count: "exact" }
      )
      .eq("tenant_id", tenantId)
      .eq("project_id", projectId)
      .eq("document_kind", "cctp")
      .eq("upload_status", "uploaded")
      .eq("classification_status", "classified")
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })),
  ]);

  if (confirmedBriefResult.error) {
    throw mapSupabaseError(
      confirmedBriefResult.error,
      "Impossible de charger le brief affaire confirme."
    );
  }
  if (primaryCctpDocumentsResult.error) {
    throw mapSupabaseError(
      primaryCctpDocumentsResult.error,
      "Impossible de charger le CCTP principal de l'intake."
    );
  }

  return {
    confirmedBrief: confirmedBriefResult.data
      ? (confirmedBriefResult.data as AffaireBriefRow)
      : null,
    cctpDocuments: (primaryCctpDocumentsResult.data ?? []) as AffaireIntakeDocumentRow[],
  };
}

function buildPrimaryCctpSource(input: {
  confirmedBrief: AffaireBriefRow | null;
  cctpDocuments: AffaireIntakeDocumentRow[];
}): StructureDraftSource {
  const { confirmedBrief, cctpDocuments } = input;
  const primaryCctpCapability = resolveAffairePreliminaryStructureCapability({
    briefDraft: confirmedBrief
      ? {
          status: "confirme",
          lots: briefLotLabels(pickAffaireBriefTextArray(confirmedBrief.lots, 20)),
        }
      : null,
    documents: cctpDocuments.map((document) => ({
      documentId: document.id,
      fileName: document.file_name,
      detectedCategory: document.document_kind === "cctp" ? "cctp" : "a_classer",
      uploadStatus: document.upload_status === "uploaded" ? "uploaded" : null,
      classificationStatus:
        document.classification_status === "classified" ? "classified" : null,
      documentPriority:
        document.document_priority === "primary" ||
        document.document_priority === "secondary"
          ? document.document_priority
          : null,
      extractedMetadata: normalizeAffaireIntakeExtractedMetadata(
        document.extracted_metadata
      ),
    })),
  });
  const primaryCctpSource =
    primaryCctpCapability.sources.find((source) => source.kind === "primary_cctp") ??
    null;

  if (!primaryCctpSource) {
    return unavailableSource(
      "primary_cctp",
      "CCTP principal",
      "Aucun CCTP principal exploitable dans l'intake."
    );
  }

  return {
    summary: {
      kind: "primary_cctp",
      label: "CCTP principal",
      available: true,
      used: primaryCctpSource.availability === "ready",
      detail: primaryCctpSource.detail,
    },
    entries: primaryCctpSource.availableLots.map((lot, index) => ({
      id: `primary-cctp-${index}`,
      kind: "primary_cctp",
      type: "cctp",
      label: "CCTP principal",
      path: truncatePath([lot]),
      excerpt: primaryCctpSource.fileName,
      fact: `Lot detecte dans le CCTP principal: ${lot}`,
      hypothesis: null,
      inference: "Signal structurel issu du CCTP principal retenu par l'intake.",
      weight: 1.3,
    })),
  };
}

function buildConfirmedBriefEntries(
  original: AffaireBriefRow,
  sourceLinks: AffaireBriefSourceLinkRow[]
) {
  const confirmedBrief = resolveBriefContext(original);
  const oldLots = Array.isArray(original.lots) ? original.lots : [];
  const lotKey = briefLotKeyFor(confirmedBrief.lots);
  const lotIndexes = new Map(confirmedBrief.lots.map((label, index) => [lotKey(label), index]));
  const sourceFileNamesByEntry = new Map<string, string[]>();

  for (const sourceLink of sourceLinks) {
    const oldLot = oldLots[sourceLink.entry_index];
    const index = sourceLink.block_key !== "lots" ? sourceLink.entry_index
      : typeof oldLot === "string" ? lotIndexes.get(lotKey(oldLot)) : undefined;
    if (index === undefined) continue;
    const key = `${sourceLink.block_key}:${index}`;
    const current = sourceFileNamesByEntry.get(key) ?? [];
    current.push(sourceLink.source_file_name);
    sourceFileNamesByEntry.set(key, current);
  }

  const entries: EstimateStructureSourceEntry[] = [];
  const pushBriefEntry = (blockKey: string, entryIndex: number, label: string) => {
    const text = toNonEmptyString(label);
    if (!text) return;

    // The derived summary can include a human instruction, never attribute it to a file.
    const sourceFileNames = blockKey === "summary" ? [] : sourceFileNamesByEntry.get(`${blockKey}:${entryIndex}`) ?? [];
    entries.push({
      id: `brief-${blockKey}-${entryIndex}`,
      kind: "confirmed_brief",
      type: "brief",
      label: "Brief confirme",
      contextOnly: blockKey === "summary" || blockKey === "project_object",
      path: truncatePath(["Brief confirme", text]),
      excerpt: sourceFileNames.length > 0 ? sourceFileNames.join(" · ") : null,
      fact: `Brief confirme: ${text}`,
      hypothesis: null,
      inference: null,
      weight: 1.55,
    });
  };

  pushBriefEntry("summary", 0, confirmedBrief.summary);
  pushBriefEntry("project_object", 0, confirmedBrief.project_object);
  CONFIRMED_BRIEF_LIST_BLOCKS.forEach(({ blockKey, limit }) => {
    pickAffaireBriefTextArray(confirmedBrief[blockKey], limit).forEach((entry, index) =>
      pushBriefEntry(blockKey, index, entry)
    );
  });

  return entries;
}

async function loadConfirmedBriefSource(input: {
  supabase: Supabase;
  confirmedBrief: AffaireBriefRow | null;
}): Promise<StructureDraftSource> {
  const { supabase, confirmedBrief } = input;
  if (!confirmedBrief?.id) {
    return unavailableSource(
      "confirmed_brief",
      "Brief confirme",
      "Aucun brief confirme disponible."
    );
  }

  const { data: confirmedBriefSourceData, error: confirmedBriefSourceError } =
    await supabase
      .from("affaire_brief_source_links" as never)
      .select(
        "source_document_id, block_key, entry_index, source_file_name" as never
      )
      .eq("brief_id", confirmedBrief.id);

  if (confirmedBriefSourceError) {
    throw mapSupabaseError(
      confirmedBriefSourceError,
      "Impossible de charger les sources du brief affaire confirme."
    );
  }

  const sourceLinks = (confirmedBriefSourceData ?? []) as AffaireBriefSourceLinkRow[];

  return {
    summary: {
      kind: "confirmed_brief",
      label: "Brief confirme",
      available: true,
      used: sourceLinks.length > 0 || Boolean(confirmedBrief.summary),
      detail: sourceLinks.length > 0
        ? `${sourceLinks.length} lien(s) de source relies au brief`
        : "Brief confirme sans liens de source exploites",
    },
    entries: buildConfirmedBriefEntries(confirmedBrief, sourceLinks),
  };
}

function buildProjectNotesSource(notes: string | null | undefined): StructureDraftSource {
  const projectNotes = toNonEmptyString(notes);
  if (!projectNotes) {
    return unavailableSource(
      "project_notes",
      "Notes affaire",
      "Aucune note affaire exploitable."
    );
  }

  return {
    summary: {
      kind: "project_notes",
      label: "Notes affaire",
      available: true,
      used: true,
      detail: "Contexte projet local utilise en fallback du brief E21.",
    },
    entries: parseProjectNotesPaths(projectNotes).map((path, index) => ({
      id: `project-notes-${index}`,
      kind: "project_notes",
      type: "brief",
      label: "Notes affaire",
      path,
      excerpt: path.join(" > "),
      fact: `Notes affaire: ${path.join(" > ")}`,
      hypothesis: null,
      inference: "Élément issu du contexte affaire local, à confirmer humainement.",
      weight: 0.95,
    })),
  };
}

function buildStructureDraftSourceBundle(
  sources: StructureDraftSource[]
): EstimateStructureDraftSourceBundle {
  const sourceSummaries = sources.map((source) => source.summary);
  const sourceEntries = sources.flatMap((source) => source.entries);
  const dedupedEntries = Array.from(
    new Map(
      sourceEntries.map((entry) => [
        `${entry.kind}::${entry.label}::${buildPathKey(entry.path)}::${entry.excerpt ?? ""}`,
        entry,
      ])
    ).values()
  )
    .sort((left, right) => right.weight - left.weight)
    .slice(0, ESTIMATE_STRUCTURE_MAX_SOURCE_ENTRIES);

  return {
    source_summaries: sourceSummaries,
    prompt_sources: buildPromptSources(sourceSummaries, dedupedEntries),
    source_entries: dedupedEntries,
  };
}

async function loadStructureDraftSourceBundle(input: {
  supabase: Supabase;
  tenantId: string;
  project: EmbeddedProjectAccess;
  version: VersionAccessRow;
}): Promise<EstimateStructureDraftSourceBundle> {
  const { supabase, tenantId, project, version } = input;

  const { latestLinkedImport, historyVersions, templateRows, assemblyRows } =
    await loadLinkedImportHistoryVersionsAndLibraries({
      supabase,
      tenantId,
      projectId: project.id,
      versionId: version.id,
    });
  const { historyItems, templateItems, linkedImportRows } =
    await loadHistoryAndTemplateSectionsWithImportRows({
      supabase,
      tenantId,
      latestLinkedImport,
      historyVersionIds: historyVersions.map((row) => row.id),
      templateIds: templateRows.map((row) => row.id),
    });

  // Built before the brief and CCTP reads: if DPGF normalization throws, those reads never run.
  const sources = [
    buildLinkedDpgfSource({ latestLinkedImport, linkedImportRows, version }),
    buildHistoricalVersionsSource({ historyVersions, historyItems }),
    buildTemplateLibrarySource({ templateRows, templateItems }),
    buildAssemblyLibrarySource(assemblyRows),
  ];

  const { confirmedBrief, cctpDocuments } = await loadConfirmedBriefAndClassifiedCctpDocuments({
    supabase,
    tenantId,
    projectId: project.id,
  });
  sources.push(buildPrimaryCctpSource({ confirmedBrief, cctpDocuments }));
  sources.push(await loadConfirmedBriefSource({ supabase, confirmedBrief }));
  sources.push(buildProjectNotesSource(project.notes));

  return buildStructureDraftSourceBundle(sources);
}

function buildGeminiPrompt(input: {
  project: EmbeddedProjectAccess;
  sourceSummaries: EstimateStructureDraftSourceSummary[];
  promptSources: EstimateStructurePromptSource[];
  heuristicNodes: EstimateStructureDraftNodePayload[];
}) {
  const sourcesBlock = input.promptSources
    .map((source) => {
      const detail = source.detail ? ` (${source.detail})` : "";
      return [
        `- ${source.label} [${source.kind}]${detail}`,
        ...source.entries.map((entry) => `  - ${entry}`),
      ].join("\n");
    })
    .join("\n");

  const heuristicBlock = flattenDraftNodes(input.heuristicNodes)
    .map((node) => `${"  ".repeat(Math.max(0, node.hierarchy_level - 1))}- ${node.label}`)
    .join("\n");

  const availableSources = input.sourceSummaries
    .filter((source) => source.available)
    .map((source) => source.label)
    .join(", ");

  return `
Tu proposes une structure de lots/chapitres pour un devis batiment.

Contraintes strictes:
- maximum 3 niveaux hierarchiques
- labels concis et actionnables
- aucune application automatique: ceci sert uniquement de preview humaine
- toujours distinguer faits, hypothèses et inferences
- chaque noeud doit avoir une provenance exploitable
- ne retourne que le JSON conforme au schema

Contexte projet:
- affaire: ${input.project.name}
- référence: ${input.project.reference ?? "non renseignee"}
- client: ${input.project.client_name ?? "non renseigné"}
- sources disponibles: ${availableSources || "aucune"}

Sources:
${sourcesBlock || "- aucune source exploitable"}

Proposition heuristique initiale:
${heuristicBlock || "- aucune proposition heuristique"}

Consignes de generation:
- privilegie les structures observees dans l'historique et les templates
- utilise le DPGF pour compléter, pas pour inventer silencieusement
- si une structure est incertaine, baisse la confiance et place le doute dans hypothèses/inferences
- les faits doivent être des observations directes des sources
- les hypothèses doivent expliciter ce qui reste à confirmer
- les inferences doivent expliciter le raisonnement de regroupement
`.trim();
}

async function buildDraftNodesFromSources(input: {
  sourceBundle: EstimateStructureDraftSourceBundle;
  project: EmbeddedProjectAccess;
  existingSections?: MutableExistingSection[];
  ai: EstimateDraftAiGeneration;
  requireExecution: () => Promise<void>;
}) {
  const { ai, project, sourceBundle } = input;
  const { source_entries, source_summaries, prompt_sources } = sourceBundle;
  // Decision text is context for the proposal, never a default title in the quote.
  const heuristicNodes = dedupeSiblingNodes(buildHeuristicNodes(source_entries.filter(entry => !entry.contextOnly)));
  let answer = null;
  let failure: unknown = null;
  if (ai && heuristicNodes.length > 0) {
    try {
      answer = await ai.generate("structure", {
        prompt: buildGeminiPrompt({
          project, sourceSummaries: source_summaries, promptSources: prompt_sources, heuristicNodes,
        }),
        schema: EstimateStructureGeminiExchangeSchema,
        context: { promptVersion: ESTIMATE_STRUCTURE_PROMPT_VERSION },
      }, input.requireExecution);
    } catch (error) {
      // The key path must stop on a refusal, spend limit, or unknown usage.
      if (ai.source === "personal_api_key" || isEstimateGenerationExecutionLost(error)) throw error;
      failure = error;
    }
  }

  const modelNodes = answer?.data
    ? mergeGeminiNodesWithHeuristic({
        nodes: answer.data.roots,
        heuristicLookup: buildHeuristicLookup(heuristicNodes),
      })
    : null;
  const annotated = annotateNodesAgainstExistingSections({
    nodes: modelNodes ?? heuristicNodes,
    existingSectionsByParent: buildExistingSectionsByParent(input.existingSections ?? []),
  });
  const weakSignalMode = isAssemblyOnlyWeakSignalMode(source_summaries);
  const tunedNodes = weakSignalMode ? deprioritizeAssemblyOnlyWeakSignalNodes(annotated) : annotated;
  const nodes = weakSignalMode || hasDefendableRootSuggestions(tunedNodes) ? tunedNodes : [];

  return {
    nodes,
    sources: source_summaries,
    metadata: {
      model: answer?.model ?? null,
      prompt_version: ESTIMATE_STRUCTURE_PROMPT_VERSION,
      used_fallback: modelNodes === null,
      billing_source: ai?.source ?? null,
      reasoning_effort: ai?.preferences.reasoningEffort ?? null,
      token_count: answer?.tokenCount ?? null,
      cost_cents: answer?.costCents ?? null,
      duration_ms: answer?.durationMs ?? null,
      source_entry_count: source_entries.length,
      generation_summary: nodes.length === 0
        ? "Aucune suggestion defendable à partir des sources disponibles."
        : answer?.data?.summary ?? (modelNodes === null ? "Aperçu de secours construit à partir des sources." : null),
      failure_code: heuristicNodes.length === 0
        ? "ESTIMATE_STRUCTURE_DRAFT_NO_SOURCES"
        : failure instanceof Error && "code" in failure && typeof failure.code === "string" ? failure.code : null,
      failure_message: failure instanceof Error ? failure.message : null,
    } satisfies EstimateStructureDraftGenerationMetadata,
  };
}

export async function buildEstimateStructurePreview(input: {
  supabase: Supabase;
  tenantId: string;
  project: EmbeddedProjectAccess;
  version: VersionAccessRow;
  ai: EstimateDraftAiGeneration;
  requireExecution: () => Promise<void>;
  existingSections?: MutableExistingSection[];
}) {
  const sourceBundle = await loadStructureDraftSourceBundle(input);
  return buildDraftNodesFromSources({ ...input, sourceBundle });
}

async function loadEstimateStructureDraftOrThrow(input: {
  supabase: Supabase;
  tenantId: string;
  versionId: string;
  draftId: string;
}) {
  const { data: draftData, error: draftError } = await input.supabase
    .from("estimate_structure_drafts")
    .select("*")
    .eq("tenant_id", input.tenantId)
    .eq("target_version_id", input.versionId)
    .eq("id", input.draftId)
    .single();

  if (draftError || !draftData) {
    if (draftError) {
      throw mapSupabaseError(draftError, "Impossible de charger la preview de structure.");
    }

    throw notFound("Preview de structure introuvable.");
  }

  const { data: nodeData, error: nodeError } = await readAllRows(() => input.supabase
    .from("estimate_structure_draft_nodes")
    .select("*", { count: "exact" })
    .eq("tenant_id", input.tenantId)
    .eq("draft_id", input.draftId)
    .order("order_index", { ascending: true })
    .order("created_at", { ascending: true }));

  if (nodeError) {
    throw mapSupabaseError(nodeError, "Impossible de charger les noeuds de structure.");
  }

  const flatNodes = ((nodeData ?? []) as EstimateStructureDraftNodeRow[]).map(
    (row) => ({
      id: row.id,
      parent_id: row.parent_node_id,
      order_index: row.order_index,
      hierarchy_level: row.hierarchy_level,
      label: row.label,
      normalized_label: row.normalized_label,
      confidence: clampConfidence(Number(row.confidence)),
      confidence_label: getConfidenceLabel(Number(row.confidence)),
      default_action: estimateStructureDraftNodeActionSchema.safeParse(
        row.default_action
      ).success
        ? (row.default_action as EstimateStructureDraftNodeAction)
        : "create",
      duplicate_match_item_id: row.duplicate_match_item_id,
      duplicate_match_path: row.duplicate_match_path,
      provenance: normalizeEvidenceEntries(row.provenance),
      facts: pickStringArray(row.facts),
      hypotheses: pickStringArray(row.hypotheses),
      inferences: pickStringArray(row.inferences),
    }))
    .sort((left, right) => {
      if (left.hierarchy_level !== right.hierarchy_level) {
        return left.hierarchy_level - right.hierarchy_level;
      }

      return left.order_index - right.order_index;
    });

  return {
    draft: draftData as EstimateStructureDraftRow,
    nodes: rebuildDraftNodes(flatNodes),
  } satisfies EstimateStructureDraftLoaded;
}

export async function readEstimateDraftAiOptionsForVersion(versionId: string) {
  const context = await getAuthenticatedContext();
  assertCanWriteEstimateWorkflows(context.tenantRole);
  const { version } = await getVersionAccessOrThrow<VersionAccessRow, EmbeddedProjectAccess>(
    context.supabase, versionId, context, STRUCTURE_DRAFT_VERSION_ACCESS
  );
  assertDraftStatus(version.status);
  return readEstimateDraftAiOptions(context);
}

export async function generateEstimateStructureDraft(
  versionId: string,
  input: GenerateEstimateStructureDraftInput
): Promise<EstimateStructureDraftResult> {
  const context = await getAuthenticatedContext();
  assertCanWriteEstimateWorkflows(context.tenantRole);
  const { supabase, tenantId, userId } = context;
  // Lot 3.2, entrée 2 (P-14) : la génération n'écrit qu'une preview, sur tout moteur.
  const { version, project } = await getVersionAccessOrThrow<VersionAccessRow, EmbeddedProjectAccess>(
    supabase, versionId, context, STRUCTURE_DRAFT_VERSION_ACCESS
  );

  assertDraftStatus(version.status);
  const draftLock = await assertDraftLockOwnedByCurrentUser({
    supabase,
    tenantId,
    versionId,
    userId,
  });

  const { data: existingItemsData, error: existingItemsError } = await readAllRows(() => supabase
    .from("estimate_items")
    .select("*", { count: "exact" })
    .eq("tenant_id", tenantId)
    .eq("version_id", versionId)
    .order("position", { ascending: true })
    .order("created_at", { ascending: true }));

  if (existingItemsError) {
    throw mapSupabaseError(existingItemsError, "Impossible de charger la structure existante.");
  }

  const ai = await resolveEstimateDraftAi({ tenantId, userId }, input.ai);

  const sourceBundle = await loadStructureDraftSourceBundle({ supabase, tenantId, project, version });
  const existingSections = buildExistingSections(
    (existingItemsData ?? []) as EstimateItemRow[]
  );

  return withEstimateGenerationExecution({
    supabase,
    versionId,
    operation: "structure_draft",
    pageSessionId: draftLock.session_id,
    useAi: ai !== null,
    run: async ({ token, requireActive }) => {
      const generation = await buildDraftNodesFromSources({
        project, existingSections, sourceBundle, ai, requireExecution: requireActive,
      });
      const summary = buildDraftSummary(generation.nodes);

      const flattenedNodes = flattenDraftNodes(generation.nodes);
      const nodeIdMap = new Map(
        flattenedNodes.map((node) => [node.id, randomUUID()] as const)
      );

      const nodesInsert: Omit<EstimateStructureDraftNodeInsert, "tenant_id" | "draft_id">[] = flattenedNodes.map(
        (node) => ({
          id: nodeIdMap.get(node.id) ?? randomUUID(),
          parent_node_id: node.parent_id
            ? nodeIdMap.get(node.parent_id) ?? null
            : null,
          order_index: node.order_index,
          hierarchy_level: node.hierarchy_level,
          label: node.label,
          normalized_label: node.normalized_label,
          confidence: node.confidence,
          default_action: node.default_action,
          duplicate_match_item_id: node.duplicate_match_item_id,
          duplicate_match_path: node.duplicate_match_path,
          provenance: toJson(node.provenance),
          facts: toJson(node.facts),
          hypotheses: toJson(node.hypotheses),
          inferences: toJson(node.inferences),
        })
      );

      const { data, error } = await supabase.rpc("persist_estimate_structure_generation", {
        p_version_id: versionId,
        p_token: token,
        p_summary: toJson(summary),
        p_sources: toJson(generation.sources),
        p_metadata: toJson(generation.metadata),
        p_nodes: toJson(nodesInsert),
      });
      if (error) throw mapEstimateGenerationWriteError(error, "Impossible d’enregistrer la preview de structure.");
      const draftData = data?.[0];
      if (!draftData) throw badRequest("Impossible de créer la preview de structure.");

      const persistedNodes = rebuildDraftNodes(
        flattenedNodes.map((node) => ({
          ...node,
          id: nodeIdMap.get(node.id) ?? node.id,
          parent_id: node.parent_id
            ? nodeIdMap.get(node.parent_id) ?? null
            : null,
        }) satisfies EstimateStructureDraftNodePayloadFlat)
      );

      return {
        draft_id: draftData.id,
        version_id: versionId,
        strategy: input.strategy ?? "hybrid",
        sources: generation.sources,
        summary,
        nodes: persistedNodes,
        generated_at: draftData.created_at,
        generation_kind: generation.metadata.used_fallback ? "fallback" : "model",
      };
    },
  });
}

export async function getEstimateStructureDraft(
  versionId: string,
  draftId: string
): Promise<EstimateStructureDraftResult> {
  const context = await getAuthenticatedContext();
  const { supabase, tenantId } = context;

  await getVersionAccessOrThrow<VersionAccessRow, EmbeddedProjectAccess>(
    supabase, versionId, context, STRUCTURE_DRAFT_VERSION_ACCESS
  );
  const loaded = await loadEstimateStructureDraftOrThrow({
    supabase,
    tenantId,
    versionId,
    draftId,
  });

  const metadata = loaded.draft.generation_metadata;
  const usedFallback = metadata && typeof metadata === "object" && !Array.isArray(metadata)
    ? metadata.used_fallback : null;
  return {
    draft_id: loaded.draft.id,
    version_id: versionId,
    strategy:
      loaded.draft.strategy === "hybrid" ? loaded.draft.strategy : "hybrid",
    sources: normalizeSourceSummaries(loaded.draft.source_overview),
    summary: normalizeDraftSummary(loaded.draft.summary),
    nodes: loaded.nodes,
    generated_at: loaded.draft.created_at,
    generation_kind: typeof usedFallback === "boolean" ? (usedFallback ? "fallback" : "model") : null,
  };
}

function collectSubtreeIds(
  rootIds: string[],
  nodesByParent: Map<string, EstimateStructureDraftNodePayload[]>
) {
  const collected = new Set<string>();
  const visit = (nodeId: string) => {
    if (collected.has(nodeId)) return;
    collected.add(nodeId);
    const children = nodesByParent.get(nodeId) ?? [];
    children.forEach((child) => visit(child.id));
  };

  rootIds.forEach((rootId) => visit(rootId));
  return collected;
}

function buildDraftNodeMaps(nodes: EstimateStructureDraftNodePayload[]) {
  const byId = new Map<string, EstimateStructureDraftNodePayload>();
  const byParent = new Map<string, EstimateStructureDraftNodePayload[]>();

  const visit = (node: EstimateStructureDraftNodePayload) => {
    byId.set(node.id, node);
    const key = node.parent_id ?? ROOT_PARENT_KEY;
    const siblings = byParent.get(key);
    if (siblings) {
      siblings.push(node);
    } else {
      byParent.set(key, [node]);
    }

    node.children.forEach(visit);
  };

  nodes.forEach(visit);
  byParent.forEach((siblings) => {
    siblings.sort((left, right) => left.order_index - right.order_index);
  });
  return {
    byId,
    byParent,
  };
}

function validateDraftOverrideMap(
  overrides: ApplyEstimateStructureDraftInput["overrides"]
) {
  const byNodeId = new Map<string, (typeof overrides)[number]>();
  overrides.forEach((override) => {
    if (byNodeId.has(override.node_id)) {
      throw badRequest(
        "Un seul override est autorise par noeud.",
        { node_id: override.node_id },
        "ESTIMATE_STRUCTURE_DRAFT_OVERRIDE_DUPLICATE"
      );
    }

    byNodeId.set(override.node_id, override);
  });
  return byNodeId;
}

function computeSectionPath(
  section: MutableExistingSection,
  sectionById: Map<string, MutableExistingSection>
) {
  const parts: string[] = [];
  let cursor: MutableExistingSection | undefined = section;
  while (cursor) {
    parts.unshift(toNonEmptyString(cursor.title) ?? "Section");
    cursor = cursor.parent_id ? sectionById.get(cursor.parent_id) : undefined;
  }
  return parts.join(" > ");
}

function throwEstimateStructureDraftApplyRpcErrorIfNeeded(error: {
  code?: string | null;
  message?: string | null;
  details?: string | null;
}) {
  const normalizedMessage = (error.message ?? "").toLowerCase();

  if (normalizedMessage.includes("estimate_structure_draft_not_pending")) {
    throw conflict(
      "Cette preview n'est plus applicable.",
      { status: "applied" },
      "ESTIMATE_STRUCTURE_DRAFT_NOT_PENDING"
    );
  }

  if (normalizedMessage.includes("estimate_structure_draft_not_found")) {
    throw notFound("Preview de structure introuvable.");
  }
}

function isApplyEstimateStructureDraftRpcMissing(error: {
  code?: string | null;
  message?: string | null;
  details?: string | null;
}) {
  const normalizedMessage = (error.message ?? "").toLowerCase();
  const normalizedDetails = (error.details ?? "").toLowerCase();

  return (
    error.code === "PGRST202" ||
    normalizedMessage.includes("apply_estimate_structure_draft") ||
    normalizedDetails.includes("apply_estimate_structure_draft")
  );
}

async function applyEstimateStructureDraftWithoutRpc(input: {
  supabase: Supabase;
  tenantId: string;
  versionId: string;
  draftId: string;
  appliedAt: string;
  plannedCreates: EstimateStructureDraftPlannedCreate[];
  plannedUpdates: EstimateStructureDraftPlannedUpdate[];
  applicationRows: EstimateStructureDraftApplicationInsert[];
}) {
  const {
    supabase,
    tenantId,
    versionId,
    draftId,
    appliedAt,
    plannedCreates,
    plannedUpdates,
    applicationRows,
  } = input;

  if (plannedCreates.length > 0) {
    const createRows: Database["public"]["Tables"]["estimate_items"]["Insert"][] =
      plannedCreates.map((item) => ({
        id: item.id,
        tenant_id: tenantId,
        version_id: versionId,
        parent_id: item.parent_id,
        item_type: item.item_type,
        position: item.position,
        title: item.title,
        source_provider: item.source_provider,
        source_job_id: item.source_job_id,
        source_file_name: item.source_file_name,
        source_page: item.source_page,
        h_mo_majoration: 1,
        k_mo_atelier: 1,
        k_mo_chantier: 1,
      }));
    const { error: createError } = await supabase
      .from("estimate_items")
      .insert(createRows);

    if (createError) {
      throw mapSupabaseError(
        createError,
        "Impossible d'appliquer la preview de structure."
      );
    }
  }

  if (plannedUpdates.length > 0) {
    const updateResults = await Promise.all(
      plannedUpdates.map((item) =>
        supabase
          .from("estimate_items")
          .update({
            title: item.title ?? undefined,
            source_provider: item.source_provider ?? undefined,
            source_job_id: item.source_job_id ?? undefined,
            source_file_name: item.source_file_name ?? undefined,
            source_page: item.source_page ?? undefined,
          })
          .eq("tenant_id", tenantId)
          .eq("version_id", versionId)
          .eq("id", item.id)
          .eq("item_type", "section")
      )
    );

    const updateError = updateResults.find((result) => result.error)?.error ?? null;
    if (updateError) {
      throw mapSupabaseError(
        updateError,
        "Impossible d'appliquer la preview de structure."
      );
    }
  }

  if (applicationRows.length > 0) {
    const { error: insertApplicationsError } = await supabase
      .from("estimate_structure_draft_applications")
      .insert(
        applicationRows.map((row) => ({
          tenant_id: tenantId,
          draft_id: draftId,
          draft_node_id: row.draft_node_id,
          target_version_id: versionId,
          estimate_item_id: row.estimate_item_id,
          applied_action: row.applied_action,
          applied_by: row.applied_by,
        }))
      );

    if (insertApplicationsError) {
      throw mapSupabaseError(
        insertApplicationsError,
        "Impossible d'appliquer la preview de structure."
      );
    }
  }

  const { error: updateDraftError } = await supabase
    .from("estimate_structure_drafts")
    .update({
      status: "applied",
      applied_at: appliedAt,
      updated_at: appliedAt,
    })
    .eq("tenant_id", tenantId)
    .eq("id", draftId);

  if (updateDraftError) {
    throw mapSupabaseError(
      updateDraftError,
      "Impossible d'appliquer la preview de structure."
    );
  }

  const { error: touchVersionError } = await supabase
    .from("estimate_versions")
    .update({
      updated_at: appliedAt,
    })
    .eq("tenant_id", tenantId)
    .eq("id", versionId);

  if (touchVersionError) {
    throw mapSupabaseError(
      touchVersionError,
      "Impossible d'appliquer la preview de structure."
    );
  }
}

export async function applyEstimateStructureDraft(
  versionId: string,
  draftId: string,
  input: ApplyEstimateStructureDraftInput
): Promise<EstimateStructureDraftApplyResult> {
  const context = await getAuthenticatedContext();
  assertCanWriteEstimateWorkflows(context.tenantRole);
  const { supabase, tenantId, userId } = context;
  const { version } = await getVersionAccessOrThrow<VersionAccessRow, EmbeddedProjectAccess>(
    supabase, versionId, context, STRUCTURE_DRAFT_VERSION_ACCESS
  );
  // Lot 3.2, entrée 2 (P-14) : une v3 s'applique par la même fonction atomique, sous le contrat d'écrivain v3
  // (20261025163000) ; jamais par l'écriture directe de secours.
  const isV3 = usesPerUnitLabor(resolveEstimateEngineVersion(version));

  assertDraftStatus(version.status);
  await assertDraftLockOwnedByCurrentUser({
    supabase,
    tenantId,
    versionId,
    userId,
  });

  const loaded = await loadEstimateStructureDraftOrThrow({
    supabase,
    tenantId,
    versionId,
    draftId,
  });

  if (loaded.draft.status !== "pending") {
    throw conflict(
      "Cette preview n'est plus applicable.",
      { status: loaded.draft.status },
      "ESTIMATE_STRUCTURE_DRAFT_NOT_PENDING"
    );
  }

  const { data: existingItemsData, error: existingItemsError } = await readAllRows(() => supabase
    .from("estimate_items")
    .select("*", { count: "exact" })
    .eq("tenant_id", tenantId)
    .eq("version_id", versionId)
    .order("position", { ascending: true })
    .order("created_at", { ascending: true }));

  if (existingItemsError) {
    throw mapSupabaseError(existingItemsError, "Impossible de charger la structure cible.");
  }

  const existingItems = (existingItemsData ?? []) as EstimateItemRow[];
  if (input.mode === "create_empty" && existingItems.length > 0) {
    throw conflict(
      "Le mode créer a vide est réservé aux versions sans structure existante.",
      undefined,
      "ESTIMATE_STRUCTURE_DRAFT_CREATE_EMPTY_REQUIRES_EMPTY_VERSION"
    );
  }

  const nodeMaps = buildDraftNodeMaps(loaded.nodes);
  const rootNodeIds = new Set(
    loaded.nodes
      .filter((node) => node.parent_id === null)
      .map((node) => node.id)
  );

  input.selected_root_node_ids.forEach((nodeId) => {
    if (!rootNodeIds.has(nodeId)) {
      throw badRequest(
        "selected_root_node_ids doit contenir uniquement des lots racine.",
        { node_id: nodeId },
        "ESTIMATE_STRUCTURE_DRAFT_SELECTED_ROOT_REQUIRED"
      );
    }
  });

  const selectedSubtreeIds = collectSubtreeIds(
    input.selected_root_node_ids,
    nodeMaps.byParent
  );
  const overrideByNodeId = validateDraftOverrideMap(input.overrides);

  overrideByNodeId.forEach((_, nodeId) => {
    if (!selectedSubtreeIds.has(nodeId)) {
      throw badRequest(
        "Un override cible un noeud non sélectionné.",
        { node_id: nodeId },
        "ESTIMATE_STRUCTURE_DRAFT_OVERRIDE_OUTSIDE_SELECTION"
      );
    }
  });

  const existingSections = buildExistingSections(existingItems);
  const sectionById = new Map(existingSections.map((section) => [section.id, section] as const));
  const existingSectionsByParent = buildExistingSectionsByParent(existingSections);
  // Après le dernier élément du parent, ligne ou section : les deux partagent les positions d'un parent.
  const nextPositionByParent = new Map<string, number>();
  existingItems.forEach((item) => {
    const key = item.parent_id ?? ROOT_PARENT_KEY;
    const current = nextPositionByParent.get(key) ?? 0;
    if (item.position > current) {
      nextPositionByParent.set(key, item.position);
    }
  });

  const allocateNextPosition = (parentId: string | null) => {
    const key = parentId ?? ROOT_PARENT_KEY;
    const next = (nextPositionByParent.get(key) ?? 0) + 1;
    nextPositionByParent.set(key, next);
    return next;
  };

  const createdItemIds: string[] = [];
  const mergedItemIds = new Set<string>();
  const plannedCreates: EstimateStructureDraftPlannedCreate[] = [];
  const plannedUpdates: EstimateStructureDraftPlannedUpdate[] = [];
  const applicationRows: EstimateStructureDraftApplicationInsert[] = [];
  let createdCount = 0;
  let mergedCount = 0;
  let skippedCount = 0;

  const registerSection = (section: MutableExistingSection) => {
    sectionById.set(section.id, section);
    const key = section.parent_id ?? ROOT_PARENT_KEY;
    const siblings = existingSectionsByParent.get(key);
    if (siblings) {
      siblings.push(section);
      siblings.sort((left, right) => left.position - right.position);
    } else {
      existingSectionsByParent.set(key, [section]);
    }
  };

  const resolveMergeTarget = (inputMerge: {
    node: EstimateStructureDraftNodePayload;
    parentItemId: string | null;
    overrideMergeIntoItemId: string | null | undefined;
  }) => {
    if (inputMerge.overrideMergeIntoItemId) {
      const explicitTarget =
        sectionById.get(inputMerge.overrideMergeIntoItemId) ?? null;

      if (!explicitTarget) {
        throw badRequest(
          "La cible de fusion sélectionnée est introuvable.",
          {
            node_id: inputMerge.node.id,
            merge_into_item_id: inputMerge.overrideMergeIntoItemId,
          },
          "ESTIMATE_STRUCTURE_DRAFT_INVALID_MERGE_TARGET"
        );
      }

      if (
        explicitTarget.parent_id !== inputMerge.parentItemId ||
        explicitTarget.hierarchy_level !== inputMerge.node.hierarchy_level
      ) {
        throw badRequest(
          "La cible de fusion sélectionnée n'est pas compatible avec le parent final.",
          {
            node_id: inputMerge.node.id,
            merge_into_item_id: inputMerge.overrideMergeIntoItemId,
          },
          "ESTIMATE_STRUCTURE_DRAFT_INVALID_MERGE_TARGET"
        );
      }

      return explicitTarget;
    }

    const preferredTarget = inputMerge.node.duplicate_match_item_id
      ? sectionById.get(inputMerge.node.duplicate_match_item_id) ?? null
      : null;

    if (
      preferredTarget &&
      preferredTarget.parent_id === inputMerge.parentItemId &&
      preferredTarget.hierarchy_level === inputMerge.node.hierarchy_level
    ) {
      return preferredTarget;
    }

    const siblings =
      existingSectionsByParent.get(inputMerge.parentItemId ?? ROOT_PARENT_KEY) ?? [];
    return (
      siblings.find(
        (section) =>
          section.normalized_label === inputMerge.node.normalized_label &&
          section.hierarchy_level === inputMerge.node.hierarchy_level
      ) ?? null
    );
  };

  const applyNode = async (
    node: EstimateStructureDraftNodePayload,
    parentItemId: string | null
  ): Promise<string | null> => {
    const override = overrideByNodeId.get(node.id);
    const action = override?.action ?? node.default_action;
    const renameTo = toNonEmptyString(override?.rename_to) ?? null;
    const label = renameTo ?? node.label;

    if (action === "skip") {
      skippedCount += 1;
      return null;
    }

    if (action === "merge") {
      const mergeTarget = resolveMergeTarget({
        node,
        parentItemId,
        overrideMergeIntoItemId: override?.merge_into_item_id,
      });

      if (!mergeTarget) {
        throw badRequest(
          "Aucune section cible n'a été trouvée pour la fusion.",
          {
            node_id: node.id,
            label: node.label,
          },
          "ESTIMATE_STRUCTURE_DRAFT_MERGE_TARGET_REQUIRED"
        );
      }

      if (renameTo && renameTo !== mergeTarget.title) {
        plannedUpdates.push({
          id: mergeTarget.id,
          title: renameTo,
          source_provider: ESTIMATE_STRUCTURE_PROVIDER,
          source_file_name: ESTIMATE_STRUCTURE_SOURCE_FILE_NAME,
          source_page: null,
          source_job_id: null,
        });

        mergeTarget.title = renameTo;
        mergeTarget.normalized_label = normalizeSectionTitleKey(renameTo);
        mergeTarget.path = computeSectionPath(mergeTarget, sectionById);
      }

      applicationRows.push({
        tenant_id: tenantId,
        draft_id: draftId,
        draft_node_id: node.id,
        target_version_id: versionId,
        estimate_item_id: mergeTarget.id,
        applied_action: "merge",
        applied_by: userId,
      });
      mergedCount += 1;
      mergedItemIds.add(mergeTarget.id);

      for (const child of node.children) {
        await applyNode(child, mergeTarget.id);
      }

      return mergeTarget.id;
    }

    const insertedId = randomUUID();
    const position = allocateNextPosition(parentItemId);
    const insertPayload: EstimateStructureDraftPlannedCreate = {
      id: insertedId,
      parent_id: parentItemId,
      item_type: "section",
      position,
      title: label,
      source_provider: ESTIMATE_STRUCTURE_PROVIDER,
      source_job_id: null,
      source_file_name: ESTIMATE_STRUCTURE_SOURCE_FILE_NAME,
      source_page: null,
    };
    plannedCreates.push(insertPayload);

    const mutableSection: MutableExistingSection = {
      id: insertPayload.id,
      parent_id: insertPayload.parent_id,
      position: insertPayload.position,
      title: insertPayload.title,
      normalized_label: normalizeSectionTitleKey(insertPayload.title),
      hierarchy_level: node.hierarchy_level,
      path: "",
    };
    mutableSection.path = computeSectionPath(mutableSection, new Map([
      ...sectionById,
      [mutableSection.id, mutableSection],
    ]));
    registerSection(mutableSection);

    applicationRows.push({
      tenant_id: tenantId,
      draft_id: draftId,
      draft_node_id: node.id,
      target_version_id: versionId,
      estimate_item_id: insertPayload.id,
      applied_action: "create",
      applied_by: userId,
    });
    createdCount += 1;
    createdItemIds.push(insertPayload.id);

    for (const child of node.children) {
      await applyNode(child, insertPayload.id);
    }

    return insertPayload.id;
  };

  for (const rootNodeId of input.selected_root_node_ids) {
    const rootNode = nodeMaps.byId.get(rootNodeId);
    if (!rootNode) {
      throw badRequest("Noeud racine introuvable.");
    }
    await applyNode(rootNode, null);
  }

  const appliedAt = new Date().toISOString();
  const { data: applyRpcData, error: applyRpcError } = await supabase.rpc(
    "apply_estimate_structure_draft",
    {
      p_draft_id: draftId,
      p_target_version_id: versionId,
      p_applied_by: userId,
      p_created_items: toJson(plannedCreates),
      p_updated_items: toJson(plannedUpdates),
      p_application_rows: toJson(applicationRows),
      p_applied_at: appliedAt,
    }
  );

  if (applyRpcError) {
    throwEstimateStructureDraftApplyRpcErrorIfNeeded(applyRpcError);
    // Une base sans 20261025163000 refuse la v3 hors contrat d'écrivain, et une v3 n'écrit jamais par le secours non
    // atomique : même refus nommé qu'avant le lot 3.2.
    if (isV3 && ((applyRpcError.message ?? "").includes("ESTIMATE_V3_WRITER_NOT_SUPPORTED") ||
      isApplyEstimateStructureDraftRpcMissing(applyRpcError))) {
      throw new EstimateEngineUnavailableError();
    }
    if (isApplyEstimateStructureDraftRpcMissing(applyRpcError)) {
      console.warn(
        "apply_estimate_structure_draft RPC missing from schema cache, using non-atomic fallback."
      );
      await applyEstimateStructureDraftWithoutRpc({
        supabase,
        tenantId,
        versionId,
        draftId,
        appliedAt,
        plannedCreates,
        plannedUpdates,
        applicationRows,
      });
    } else {
      throw mapSupabaseError(
        applyRpcError,
        "Impossible d'appliquer la preview de structure."
      );
    }
  }

  const rpcResult = Array.isArray(applyRpcData)
    ? ((applyRpcData[0] as EstimateStructureDraftApplyRpcResult | undefined) ?? null)
    : null;

  if (!rpcResult && !applyRpcError) {
    throw badRequest("Impossible d'appliquer la preview de structure.");
  }

  const versionToken = await fetchEstimateVersionToken({
    supabase,
    tenantId,
    versionId,
  });

  return {
    draft_id: draftId,
    version_id: versionId,
    mode: input.mode,
    created_count: createdCount,
    merged_count: mergedCount,
    skipped_count: skippedCount,
    created_item_ids: createdItemIds,
    merged_item_ids: Array.from(mergedItemIds),
    version: versionToken,
  };
}

/** A version's structure-draft applications. It needs only the version id, so the editor read starts it with the items. */
export function readAiStructureApplicationsForVersion(input: {
  supabase: Supabase;
  tenantId: string;
  versionId: string;
}) {
  return readAllRows(() => input.supabase
    .from("estimate_structure_draft_applications")
    .select("draft_id, draft_node_id, estimate_item_id, applied_action, created_at, id, estimate_items!inner(version_id)", { count: "exact" })
    .eq("tenant_id", input.tenantId)
    .eq("estimate_items.version_id", input.versionId));
}

export async function enrichEstimateItemsWithAiStructureProvenance(input: {
  supabase: Supabase;
  tenantId: string;
  versionId?: string;
  items: EstimateItemRow[];
  /** `readAiStructureApplicationsForVersion` already started for `versionId`. */
  versionApplications?: ReturnType<typeof readAiStructureApplicationsForVersion>;
}) {
  const itemIds = input.items.map((item) => item.id);

  if (itemIds.length === 0) {
    return input.items;
  }

  const { data: applicationData, error: applicationError } = input.versionId
    ? await (input.versionApplications ?? readAiStructureApplicationsForVersion({ supabase: input.supabase, tenantId: input.tenantId, versionId: input.versionId }))
    : await selectInChunks(itemIds, (chunk) => readAllRows(() => input.supabase
      .from("estimate_structure_draft_applications")
      .select(
        "draft_id, draft_node_id, estimate_item_id, applied_action, created_at, id",
        { count: "exact" }
      )
      .eq("tenant_id", input.tenantId)
      .in("estimate_item_id", chunk)));

  if (applicationError || !applicationData || applicationData.length === 0) {
    return input.items;
  }

  // The item FK, rather than the application's historical target, defines membership.
  const itemIdSet = new Set(itemIds);
  const applications = (applicationData as Array<Pick<
    Database["public"]["Tables"]["estimate_structure_draft_applications"]["Row"],
    "id" | "draft_id" | "draft_node_id" | "estimate_item_id" | "applied_action" | "created_at"
  >>).filter((row) => itemIdSet.has(row.estimate_item_id));

  const draftNodeIds = Array.from(
    new Set(applications.map((row) => row.draft_node_id))
  );
  const draftIds = Array.from(new Set(applications.map((row) => row.draft_id)));

  const [draftNodeResult, draftResult] = await Promise.all([
    selectInChunks(draftNodeIds, (chunk) =>
      input.supabase
        .from("estimate_structure_draft_nodes")
        .select("*")
        .eq("tenant_id", input.tenantId)
        .in("id", chunk)
    ),
    readAllRowsInChunks(draftIds, (pageIds) => input.supabase
      .from("estimate_structure_drafts")
      .select("id, created_at, generation_metadata", { count: "exact" })
      .eq("tenant_id", input.tenantId)
      .in("id", pageIds)),
  ]);

  if (draftNodeResult.error || draftResult.error) {
    return input.items;
  }

  const draftNodeById = new Map(
    ((draftNodeResult.data ?? []) as EstimateStructureDraftNodeRow[]).map((row) => [
      row.id,
      row,
    ] as const)
  );
  const draftById = new Map(
    ((draftResult.data ?? []) as Array<{
      id: string;
      created_at: string;
      generation_metadata: Json;
    }>).map((row) => [row.id, row] as const)
  );

  const applicationsByItemId = new Map<
    string,
    Array<{
      draft_id: string;
      draft_node_id: string;
      estimate_item_id: string;
      applied_action: string;
      created_at: string;
    }>
  >();

  applications.forEach((row) => {
    const current = applicationsByItemId.get(row.estimate_item_id);
    if (current) {
      current.push(row);
      return;
    }

    applicationsByItemId.set(row.estimate_item_id, [row]);
  });

  return input.items.map((item) => {
    const applications = applicationsByItemId.get(item.id);
    if (!applications || applications.length === 0) {
      return item;
    }

    const enrichedApplications = applications
      .map((application) => {
        const node = draftNodeById.get(application.draft_node_id);
        const draft = draftById.get(application.draft_id);
        if (!node || !draft) {
          return null;
        }

        const generationMetadata =
          draft.generation_metadata && typeof draft.generation_metadata === "object"
            ? (draft.generation_metadata as JsonRecord)
            : {};

        return {
          draft_id: application.draft_id,
          draft_node_id: application.draft_node_id,
          applied_action: application.applied_action,
          applied_at: application.created_at,
          generated_at: draft.created_at,
          label: node.label,
          hierarchy_level: node.hierarchy_level,
          confidence: clampConfidence(Number(node.confidence)),
          confidence_label: getConfidenceLabel(Number(node.confidence)),
          provenance: normalizeEvidenceEntries(node.provenance),
          facts: pickStringArray(node.facts),
          hypotheses: pickStringArray(node.hypotheses),
          inferences: pickStringArray(node.inferences),
          generation_mode:
            typeof generationMetadata.model === "string"
              ? generationMetadata.model
              : null,
          used_fallback: Boolean(generationMetadata.used_fallback),
        };
      })
      .filter((application): application is NonNullable<typeof application> => Boolean(application));

    if (enrichedApplications.length === 0) {
      return item;
    }

    return {
      ...item,
      source_file_name:
        toNonEmptyString(item.source_file_name) ?? ESTIMATE_STRUCTURE_SOURCE_FILE_NAME,
      source_metadata: {
        // TI-682: a takeoff apply can mark this line later; its marker stays readable after this projection.
        ...keepTakeoffProvision(item.source_metadata),
        kind: ESTIMATE_STRUCTURE_PROVIDER,
        application_count: enrichedApplications.length,
        applications: enrichedApplications,
      } satisfies JsonRecord,
      source_extracted_at: enrichedApplications[0]?.generated_at ?? null,
    };
  });
}
