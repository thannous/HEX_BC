import type {
  AffaireRegisterEntry,
  AffaireRegisterEntryKind,
  AffaireRegisterRevalidationCause,
  AffaireRegisterRevalidationImpactedStage,
  AffaireRegisterEntrySeverity,
  AffaireRegisterEntryStatus,
  AffaireRegisterPageResult,
  AffaireRegisterScopeOptions,
  AffaireRegisterSummary,
  AffaireRegisterTimelineEvent,
} from "@/lib/affaires/register";
import type { DossierDocument } from "@/lib/affaires/document-triage";

export type AffaireRegisterCardProps = {
  onAddDocuments?: () => void;
  onOpenDocuments?: () => void;
  briefContext?: {
    documents?: readonly DossierDocument[];
    assumptions?: readonly string[];
    clientName?: string;
    onEditClient?: (suggestion: string) => void;
    takeoffEnabled?: boolean;
  };
  projectId: string;
  versionId: string | null;
  registerPage: AffaireRegisterPageResult | null;
  scopeOptions: AffaireRegisterScopeOptions;
  summary?: AffaireRegisterSummary | null;
  timelineEvents?: AffaireRegisterTimelineEvent[];
  isReadOnly?: boolean;
  errorMessage?: string;
};

export type RegisterScopeType = "project" | "lot" | "line" | "exception";

export type RegisterFilters = {
  status?: AffaireRegisterEntryStatus | null;
  severity?: AffaireRegisterEntrySeverity | null;
  kind?: AffaireRegisterEntryKind | null;
  revalidationRequired?: boolean;
  closedOnly?: boolean;
  search?: string;
  blockingOnly?: boolean;
  cursor?: string | null;
};

export type RegisterEntryFormState = {
  kind: AffaireRegisterEntryKind;
  severity: AffaireRegisterEntrySeverity;
  text: string;
  scopeType: RegisterScopeType;
  scopeId: string;
  scopeRef: string;
  scopeLabel: string;
  sourceFileName: string;
};

export type RegisterRevalidationFormState = {
  cause: AffaireRegisterRevalidationCause;
  impactedStages: AffaireRegisterRevalidationImpactedStage[];
  triggerFileName: string;
};

export type PendingTransition =
  | {
      kind: "status";
      entry: AffaireRegisterEntry;
      nextStatus: AffaireRegisterEntryStatus;
    }
  | {
      kind: "continue_with_hypothesis";
      entry: AffaireRegisterEntry;
    }
  | {
      kind: "request_revalidation";
      entry: AffaireRegisterEntry;
    };
