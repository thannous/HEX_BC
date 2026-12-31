import { mailFindingsSchema } from "./intake-mail.ts";
import { BRIEF_POINT_MAX_LENGTH } from "./brief-limits.ts";
import { decisionReviewSchema } from "./brief-decisions.ts";
import { scopeInstructionSchema } from "./scope-instruction.ts";
import { z } from "zod";
import { drawingNotesSchema } from "./drawing-evidence.ts";
import { drawingViewSchema } from "../takeoff/drawing-view.ts";
import { namesCommercialQuote } from "./intake-commercial-quote.ts";
// TesterArmy also loads the canonical intake contract directly in Node.
import { planIdentitySchema } from "../takeoff/plan-revision-identity.ts";
import { planExportOriginSchema } from "./plan-export-origin.ts";

/** The pricing notes a brief was prepared with, and whether its analysis read them. */
export const briefNotesReceiptSchema = z.object({ revision: z.string(), analyzed: z.boolean() });
export type BriefNotesReceipt = z.infer<typeof briefNotesReceiptSchema>;

export const AFFAIRE_INTAKE_BUCKET = "affaire-intake";
export const AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024;
export const AFFAIRE_INTAKE_MAX_FILE_SIZE_LABEL = "50 Mo";
export const AFFAIRE_INTAKE_ACCEPTED_FORMATS_LABEL = "PDF, images, Excel, CSV, Word, PowerPoint (PPTX, PPT en dépôt seul), TXT, EML, DWG, DXF, RVT, IFC, FCStd";

export const AFFAIRE_INTAKE_ALLOWED_EXTENSIONS = [
  "pdf",
  "png",
  "jpg",
  "jpeg",
  "webp",
  "txt",
  "csv",
  "eml",
  "xls",
  "xlsx",
  "doc",
  "docx",
  "pptx",
  "ppt",
  "dwg",
  "dxf",
  "rvt",
  "fcstd",
  "ifc",
] as const;

/** The two creation entry points accept the same individual pieces. ZIPs use the dossier flow. */
export function affaireSelectionError(files: readonly Pick<File, "name" | "size">[]) {
  for (const file of files) {
    if (!file.size) return `« ${file.name} » est vide. Sélectionnez une autre copie.`;
    if (file.size > AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES) return `« ${file.name} » dépasse ${AFFAIRE_INTAKE_MAX_FILE_SIZE_LABEL}.`;
    if (!AFFAIRE_INTAKE_ALLOWED_EXTENSIONS.some(ext => file.name.toLowerCase().endsWith("." + ext))) {
      return `Format non pris en charge pour « ${file.name} ». Pour un ZIP, créez l’affaire puis utilisez « Dossier ou ZIP ».`;
    }
  }
  return "";
}

export const AFFAIRE_INTAKE_ALLOWED_MIME_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "text/plain",
  "text/csv",
  "message/rfc822",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
] as const;

export const AFFAIRE_INTAKE_CAD_NOTICE = "Original CAO/BIM conservé. Aperçu et métré non disponibles dans ce format : pour une maquette Revit, exportez-la en IFC et déposez ce fichier pour la voir en 3D et relever ses quantités ; sinon ajoutez un export PDF pour les plans ou un quantitatif pour les quantités.";

const CAD_MIME_TYPES: Record<string, readonly string[]> = {
  dwg: ["application/octet-stream", "image/vnd.dwg", "application/acad", "application/x-acad", "application/dwg", "application/x-dwg", "image/x-dwg"],
  dxf: ["application/octet-stream", "image/vnd.dxf", "application/dxf", "application/x-dxf", "image/x-dxf", "text/plain"],
  rvt: ["application/octet-stream", "application/vnd.autodesk.revit", "application/x-revit"],
  // A FreeCAD document is a zip and may be announced as one.
  fcstd: ["application/octet-stream", "application/zip", "application/x-zip-compressed", "application/x-extension-fcstd"],
  // An IFC model is a STEP file, a text: browsers name it in several ways, or not at all.
  ifc: ["application/octet-stream", "application/x-step", "application/step", "model/ifc", "application/ifc", "application/x-ifc", "text/plain"],
};

export function isAffaireIntakeCadDocument(fileName: string) {
  return Object.hasOwn(CAD_MIME_TYPES, getAffaireIntakeFileExtension(fileName));
}

/** A DXF is read in MergeOne (view, quantities, plotted PDF), and so is a DWG once converted; a FreeCAD document shows its objects and its sketches; an IFC model is seen in 3D and counted; an RVT is only kept. */
export const AFFAIRE_INTAKE_DXF_NOTICE = "Original DXF conservé. Ouvrez-le pour visualiser le plan et relever ses quantités ; ajoutez son tracé PDF au dossier pour le métré.";
export const AFFAIRE_INTAKE_FCSTD_NOTICE = "Original FreeCAD conservé. Ouvrez-le pour voir l’aperçu de la maquette, ses objets avec leurs dimensions et ses esquisses ; pour le métré, ajoutez le tracé PDF de ses esquisses ou un export PDF de ses plans.";
export const AFFAIRE_INTAKE_IFC_NOTICE = "Maquette IFC conservée. Ouvrez-la pour la voir en 3D et relever ses quantités par réseau, classe, type et niveau.";
export const AFFAIRE_INTAKE_DWG_NOTICE = "Original DWG conservé. Ouvrez-le pour visualiser le plan et relever ses quantités (formats AutoCAD R13 à 2018) ; ajoutez son tracé PDF au dossier pour le métré.";

/** Where the browser asks for a piece of the dossier: the piece itself (`preview`), or the DXF the server converts a DWG into (`drawing`). */
export function affaireIntakeFileUrl(projectId: string, documentId: string, part: "preview" | "drawing" | "transcription" | "ifc-selection"): string {
  return `/api/affaires/${encodeURIComponent(projectId)}/intake/files/${encodeURIComponent(documentId)}/${part}`;
}

export function affaireIntakeCadNotice(fileName: string): string | null {
  if (!isAffaireIntakeCadDocument(fileName)) return null;
  const extension = getAffaireIntakeFileExtension(fileName);
  if (extension === "dxf") return AFFAIRE_INTAKE_DXF_NOTICE;
  if (extension === "dwg") return AFFAIRE_INTAKE_DWG_NOTICE;
  if (extension === "ifc") return AFFAIRE_INTAKE_IFC_NOTICE;
  return extension === "fcstd" ? AFFAIRE_INTAKE_FCSTD_NOTICE : AFFAIRE_INTAKE_CAD_NOTICE;
}

export const LEGACY_PPT_NOTICE = "Original PPT conservé. Pour l'analyser, enregistrez-le en PPTX ou exportez-le en PDF.";
export function powerPointFormat(name: string) {
  const ext = getAffaireIntakeFileExtension(name);
  return ext === "ppt" || ext === "pptx" ? ext : null;
}

export function getAffaireIntakeAllowedMimeTypes(fileName: string): readonly string[] {
  const presentation = powerPointFormat(fileName);
  if (presentation) return [DIRECT_EXTENSION_MIME_TYPES[presentation], "application/octet-stream",
    ...(presentation === "pptx" ? ["application/zip", "application/x-zip-compressed"] : ["application/x-mspowerpoint"])];
  return isAffaireIntakeCadDocument(fileName)
    ? CAD_MIME_TYPES[getAffaireIntakeFileExtension(fileName)]
    : AFFAIRE_INTAKE_ALLOWED_MIME_TYPES;
}

export const affaireIntakeDocumentKindSchema = z.enum([
  "dpgf",
  "commercial_quote",
  "accepted_quote",
  "plans",
  "cctp",
  "bpu_dqe",
  "annexes",
  "emails",
  "a_classer",
]);

// Only a human can identify a sale made outside MergeOne.
export const intakeAiDocumentKindSchema = affaireIntakeDocumentKindSchema.exclude(["accepted_quote"]);

export const affaireIntakeUploadStatusSchema = z.enum([
  "deposited",
  "launch_queued",
  "launch_processing",
  "queued",
  "processing",
  "ready",
  "partial_failure",
  "failed",
]);

export const affaireIntakeDocumentUploadStatusSchema = z.enum([
  "pending",
  "uploaded",
  "rejected",
]);

export const affaireIntakeClassificationStatusSchema = z.enum([
  "awaiting_launch",
  "queued",
  "processing",
  "classified",
  "ambiguous",
  "failed",
]);

export const affaireIntakeClassificationSourceSchema = z.enum([
  "ai",
  "heuristic",
  "manual",
]);
export const affaireIntakeDocumentPrioritySchema = z.enum([
  "primary",
  "secondary",
]);
export const affaireIntakeBriefStatusSchema = z.enum([
  "a_confirmer",
  "confirme",
]);
export const BRIEF_REVIEW_SECTIONS = ["scope", "assumptions", "vigilance_points", "missing_elements"] as const;
export type BriefReviewSection = (typeof BRIEF_REVIEW_SECTIONS)[number];
export const BRIEF_REVIEW_FIELDS = {
  scope: "scope",
  assumptions: "assumptions",
  vigilance_points: "vigilancePoints",
  missing_elements: "missingElements",
} as const satisfies Record<BriefReviewSection, keyof AffaireIntakeBriefDraft>;
export const reviewedBriefSectionsSchema = z.array(z.enum(BRIEF_REVIEW_SECTIONS))
  .max(BRIEF_REVIEW_SECTIONS.length)
  .refine((sections) => new Set(sections).size === sections.length, "Rubrique validée en double.");

export const affaireIntakeBriefBlockKeySchema = z.enum([
  "summary",
  "project_object",
  "scope",
  "lots",
  "received_pieces",
  "assumptions",
  "vigilance_points",
  "missing_elements",
]);

// Zod >= 4.6 follows RFC 3339 and rejects datetimes without seconds, but a
// model asked for an ISO 8601 deadline may still answer "2026-11-15T12:00Z".
const MINUTE_PRECISION_DATETIME =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(Z|[+-]\d{2}:\d{2})$/i;

function addMissingDatetimeSeconds(value: unknown) {
  return typeof value === "string"
    ? value.replace(MINUTE_PRECISION_DATETIME, "$1:00$2")
    : value;
}

const affaireIntakeAiMetadataSchema = z
  .object({
    projectName: z.string().trim().max(255).nullable(),
    clientName: z.string().trim().max(255).nullable(),
    deadlineAt: z.preprocess(
      addMissingDatetimeSeconds,
      z.string().datetime({ offset: true }).nullable()
    ),
    detectedLots: z.array(z.string().trim().min(1).max(160)).max(20),
    detectedVariants: z.array(z.string().trim().min(1).max(160)).max(20),
    drawingNotes: drawingNotesSchema.optional(),
    documentNature: z.string().trim().min(1).max(160).nullable().optional(),
  })
  .strict();

export const affaireIntakeCategoryProposalSchema = z.object({
  category: affaireIntakeDocumentKindSchema,
  confidence: z.number().min(0).max(1),
  analyzedAt: z.string().datetime({ offset: true }),
  nature: z.string().trim().min(1).max(160).nullable(),
}).strict();

const intakePlanRevisionProofSchema = z.object({
  identity: planIdentitySchema,
  source: z.enum(["title_block", "filename"]),
  indexSource: z.literal("filename").optional(),
}).strict().nullable();
export type IntakePlanRevisionProof = z.infer<typeof intakePlanRevisionProofSchema>;

// A deposit hint is not a classification or an assertion that a quotation was accepted.
const intakeCoverHintSchema = z.enum(["plans", "cctp", "bpu_dqe", "dpgf", "nomenclature", "commercial_quote"]);
export type IntakeCoverHint = z.infer<typeof intakeCoverHintSchema>;
export const intakeCoverCategory = (hint: IntakeCoverHint) => hint === "nomenclature" ? "annexes" : hint;

// These are dossier roles attached to an annex, never a new DPGF or an accepted quote.
export const documentUseSchema = z.enum(["planning", "methodology", "reference_estimate"]);
export type DocumentUse = z.infer<typeof documentUseSchema>;
/** The role of a contextual annex, which stays outside the scope and the quantities. Undefined for any other piece. */
export function annexUse(kind: string, use: unknown): DocumentUse | undefined {
  return kind === "annexes" ? documentUseSchema.safeParse(use).data : undefined;
}

export const affaireIntakeExtractedMetadataSchema = affaireIntakeAiMetadataSchema.extend({
  dce: z.object({ id: z.string().regex(/^[a-f0-9]{64}$/), index: z.number().int().nonnegative() }).optional(),
  dceScopes: z.array(z.object({
    id: z.string().regex(/^[a-f0-9]{64}$/), receipt: z.string().regex(/^[a-f0-9]{64}$/),
    date: z.string().datetime(), lots: z.array(z.string().max(160)).max(20),
  })).optional(),
  drawingView: drawingViewSchema.optional(),
  drawingPartial: z.boolean().optional(),
  mailFindings: mailFindingsSchema.optional(),
  contentReading: z.strictObject({
    status: z.enum(["unread", "completed", "partial", "failed"]),
    sourceSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  }).optional(),
  presentation: z.strictObject({
    count: z.int().positive(),
    slides: z.array(z.strictObject({
      number: z.int().positive(), text: z.string().max(12000),
      observations: z.array(z.string().max(180)).max(80),
    })).max(80),
  }).optional(),
  aiCategoryProposal: affaireIntakeCategoryProposalSchema.optional(),
  planRevisionProof: intakePlanRevisionProofSchema.optional(),
  coverHint: intakeCoverHintSchema.optional(),
  consultationRules: z.boolean().optional(),
  documentUse: documentUseSchema.optional(),
  planOrigin: planExportOriginSchema.optional(),
}).strict();

export const affaireIntakeClassificationResultSchema = z
  .object({
    documentKind: affaireIntakeDocumentKindSchema,
    confidence: z.number().min(0).max(1),
    issues: z.array(z.string().trim().min(1).max(240)).max(10).default([]),
    extractedMetadata: affaireIntakeExtractedMetadataSchema.default({
      projectName: null,
      clientName: null,
      deadlineAt: null,
      detectedLots: [],
      detectedVariants: [],
    }),
  })
  .strict();

// The provider returns extracted facts only; proposal identity/date are server-owned.
export const affaireIntakeClassificationAiResultSchema = affaireIntakeClassificationResultSchema.extend({
  documentKind: intakeAiDocumentKindSchema,
  extractedMetadata: affaireIntakeAiMetadataSchema.default({ projectName: null, clientName: null, deadlineAt: null, detectedLots: [], detectedVariants: [] }),
});

export type AffaireIntakeDocumentKind = z.infer<
  typeof affaireIntakeDocumentKindSchema
>;
export type AffaireIntakeUploadStatus = z.infer<
  typeof affaireIntakeUploadStatusSchema
>;
export type AffaireIntakeDocumentUploadStatus = z.infer<
  typeof affaireIntakeDocumentUploadStatusSchema
>;
export type AffaireIntakeClassificationStatus = z.infer<
  typeof affaireIntakeClassificationStatusSchema
>;
export type AffaireIntakeClassificationSource = z.infer<
  typeof affaireIntakeClassificationSourceSchema
>;
export type AffaireIntakeDocumentPriority = z.infer<
  typeof affaireIntakeDocumentPrioritySchema
>;
export type AffaireIntakeBriefStatus = z.infer<
  typeof affaireIntakeBriefStatusSchema
>;
export type AffaireIntakeBriefBlockKey = z.infer<
  typeof affaireIntakeBriefBlockKeySchema
>;
export type AffaireIntakeExtractedMetadata = z.infer<
  typeof affaireIntakeExtractedMetadataSchema
>;
export type AffaireIntakeClassificationResult = z.infer<
  typeof affaireIntakeClassificationResultSchema
>;

export type AffaireIntakeWorkspaceMissingPiece = {
  code: string;
  label: string;
  severity: "info" | "warning" | "critical";
};

export type AffaireIntakeReadinessImpact = "none" | "warning" | "critical";
export type AffaireIntakeDominantAction = "none" | "review" | "missing";

export type AffaireIntakeReadinessSnapshot = {
  reviewDocumentsCount: number;
  missingPiecesCount: number;
  criticalMissingPiecesCount: number;
  provisionalMissingPiecesCount: number;
  provisionalCriticalMissingPiecesCount: number;
  confirmedMissingPiecesCount: number;
  confirmedCriticalMissingPiecesCount: number;
  reviewCouldLiftCriticalMissing: boolean;
  reviewBeforeMissing: boolean;
  dominantAction: AffaireIntakeDominantAction;
  hubReadinessImpact: AffaireIntakeReadinessImpact;
};

export type AffaireIntakeWorkspaceDocumentSummary = {
  uploadStatus: AffaireIntakeDocumentUploadStatus;
  classificationStatus: AffaireIntakeClassificationStatus;
  documentKind: AffaireIntakeDocumentKind;
  documentPriority?: AffaireIntakeDocumentPriority | null;
};

export type AffaireIntakeReviewableDocument = {
  fileName?: string | null;
  uploadStatus?: AffaireIntakeDocumentUploadStatus | null;
  classificationStatus?: AffaireIntakeClassificationStatus | null;
  detectedCategory?: AffaireIntakeDocumentKind | null;
  documentKind?: AffaireIntakeDocumentKind | null;
  confidence?: number | null;
  issues?: string[] | null;
};

export const AFFAIRE_INTAKE_MISSING_PIECE_KIND_BY_CODE: Record<
  string,
  Exclude<AffaireIntakeDocumentKind, "annexes" | "emails" | "a_classer">
> = {
  missing_dpgf: "dpgf",
  missing_plans: "plans",
  missing_cctp: "cctp",
  missing_bpu_dqe: "bpu_dqe",
};

export const AFFAIRE_INTAKE_DOCUMENT_KIND_LABELS: Record<
  AffaireIntakeDocumentKind,
  string
> = {
  dpgf: "DPGF",
  commercial_quote: "Devis / offre",
  accepted_quote: "Devis accepté",
  plans: "Plans",
  cctp: "CCTP",
  bpu_dqe: "BPU / DQE",
  annexes: "Annexes",
  emails: "Emails / courriers",
  a_classer: "À classer",
};

export const AFFAIRE_INTAKE_DOCUMENT_PRIORITY_LABELS: Record<
  AffaireIntakeDocumentPriority,
  string
> = {
  primary: "Principal",
  secondary: "Complémentaire",
};

export const AFFAIRE_INTAKE_BRIEF_BLOCK_LABELS: Record<
  AffaireIntakeBriefBlockKey,
  string
> = {
  summary: "Synthèse",
  project_object: "Objet de l’étude",
  scope: "Périmètre détecté",
  lots: "Lots concernés",
  received_pieces: "Pièces reçues",
  assumptions: "Hypothèses initiales",
  vigilance_points: "Points de vigilance",
  missing_elements: "Éléments manquants",
};

export const affaireIntakeBriefSourceSchema = z
  .object({
    blockKey: affaireIntakeBriefBlockKeySchema,
    entryIndex: z.number().int().min(0),
    sourceDocumentId: z.string().uuid(),
    sourceFileName: z.string().trim().min(1).max(255),
    rationale: z.string().trim().max(240).nullable(),
  })
  .strict();

export const affaireIntakeBriefDraftSchema = z
  .object({
    status: affaireIntakeBriefStatusSchema,
    summary: z.string().trim().min(1).max(900),
    summaryEdited: z.boolean().optional(),
    lotsEdited: z.boolean().optional(),
    projectObject: z.string().trim().min(1).max(400),
    scopeInstruction: scopeInstructionSchema.optional(),
    // Draft text for the editor only. It never sets the estimator's instruction.
    decisionReview: decisionReviewSchema.optional(),
    pricingScopeProposal: z.string().trim().min(1).max(900).optional(),
    scope: z.array(z.string().trim().min(1).max(BRIEF_POINT_MAX_LENGTH)).max(12),
    lots: z.array(z.string().trim().min(1).max(160)).max(20),
    receivedPieces: z.array(z.string().trim().min(1).max(255)),
    assumptions: z.array(z.string().trim().min(1).max(BRIEF_POINT_MAX_LENGTH)).max(12),
    vigilancePoints: z.array(z.string().trim().min(1).max(BRIEF_POINT_MAX_LENGTH)).max(12),
    missingElements: z.array(z.string().trim().min(1).max(BRIEF_POINT_MAX_LENGTH)).max(12),
    resolvedPlanGapIndexes: z.array(z.number().int().min(0).max(11)).max(12).optional(),
    updatedAt: z.string().datetime({ offset: true }).optional(),
    sources: z.array(affaireIntakeBriefSourceSchema),
    uploadId: z.string().uuid().nullable(),
    lastGeneratedAt: z.string().datetime({ offset: true }).nullable(),
    confirmedAt: z.string().datetime({ offset: true }).nullable(),
  })
  .strict();

export type AffaireIntakeBriefSource = z.infer<
  typeof affaireIntakeBriefSourceSchema
>;
export type AffaireIntakeBriefDraft = z.infer<
  typeof affaireIntakeBriefDraftSchema
>;

export type AffairePreliminaryStructureSourceKind =
  | "confirmed_brief"
  | "primary_cctp";

export type AffairePreliminaryStructureSource = {
  kind: AffairePreliminaryStructureSourceKind;
  availability: "ready" | "limited";
  label: string;
  detail: string;
  availableLots: string[];
  documentId: string | null;
  fileName: string | null;
};

export type AffairePreliminaryStructureCapability = {
  canOpen: boolean;
  primarySourceKind: AffairePreliminaryStructureSourceKind | null;
  availableLots: string[];
  sources: AffairePreliminaryStructureSource[];
};

type AffairePreliminaryStructureWorkspaceDocument = {
  documentId?: string | null;
  fileName?: string | null;
  detectedCategory?: AffaireIntakeDocumentKind | null;
  uploadStatus?: AffaireIntakeDocumentUploadStatus | null;
  classificationStatus?: AffaireIntakeClassificationStatus | null;
  documentPriority?: AffaireIntakeDocumentPriority | null;
  extractedMetadata?: AffaireIntakeExtractedMetadata | null;
};

type AffairePreliminaryStructureBrief = Pick<
  AffaireIntakeBriefDraft,
  "status" | "lots"
>;

const DEFAULT_EXTRACTED_METADATA: AffaireIntakeExtractedMetadata = {
  projectName: null,
  clientName: null,
  deadlineAt: null,
  detectedLots: [],
  detectedVariants: [],
};

const DIRECT_EXTENSION_MIME_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  txt: "text/plain",
  csv: "text/csv",
  eml: "message/rfc822",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  dwg: "application/octet-stream",
  dxf: "application/octet-stream",
  rvt: "application/octet-stream",
  fcstd: "application/octet-stream",
  ifc: "application/octet-stream",
};

export function isAffaireIntakePrimaryEligibleKind(
  kind: AffaireIntakeDocumentKind,
) {
  return kind === "dpgf" || kind === "cctp";
}

const DOCUMENT_KIND_HINTS: Array<{
  kind: Exclude<AffaireIntakeDocumentKind, "annexes" | "a_classer">;
  patterns: RegExp[];
  defaultConfidence: number;
}> = [
  {
    kind: "emails",
    patterns: [/\bmail\b/i, /\bemail\b/i, /\bcourrier\b/i, /\.eml$/i],
    defaultConfidence: 0.96,
  },
  {
    kind: "dpgf",
    patterns: [
      /\bdpgf\b/i,
      /\bdecomposition\b/i,
      /\bdecompte\b/i,
      /\bquantitatif\b/i,
      /\bestimatif\b/i,
    ],
    defaultConfidence: 0.92,
  },
  {
    kind: "bpu_dqe",
    patterns: [
      /\bbpu\b/i,
      /\bdqe\b/i,
      /\bbordereau\b/i,
      /\bdevis quantitatif\b/i,
    ],
    defaultConfidence: 0.91,
  },
  {
    kind: "cctp",
    patterns: [
      /\bcctp\b/i,
      /\bcahier\b/i,
      /\bclauses techniques\b/i,
      /\bdescriptif\b/i,
    ],
    defaultConfidence: 0.89,
  },
  {
    kind: "plans",
    patterns: [
      /\bplans?\b/i,
      /\bcoupes?\b/i,
      /\bsynoptiques?\b/i,
      /\bschemas?\b/i,
      /\bimplantations?\b/i,
      /\bfaçade\b/i,
      /\bfacades?\b/i,
      /\belevations?\b/i,
      /\brdc\b/i,
    ],
    defaultConfidence: 0.84,
  },
];

function clampConfidence(value: number) {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}

export function createEmptyAffaireIntakeExtractedMetadata(): AffaireIntakeExtractedMetadata {
  return {
    projectName: DEFAULT_EXTRACTED_METADATA.projectName,
    clientName: DEFAULT_EXTRACTED_METADATA.clientName,
    deadlineAt: DEFAULT_EXTRACTED_METADATA.deadlineAt,
    detectedLots: [],
    detectedVariants: [],
  };
}

export function normalizeAffaireIntakeExtractedMetadata(
  value: unknown
): AffaireIntakeExtractedMetadata {
  const parsed = affaireIntakeExtractedMetadataSchema.safeParse(value);
  if (parsed.success) {
    return parsed.data;
  }

  if (value && typeof value === "object") {
    const { aiCategoryProposal: proposal, planRevisionProof: proof, planOrigin, coverHint, documentUse, ...facts } = value as Record<string, unknown>;
    const base = affaireIntakeAiMetadataSchema.safeParse(facts);
    const category = affaireIntakeCategoryProposalSchema.safeParse(proposal);
    const plan = intakePlanRevisionProofSchema.safeParse(proof);
    const origin = planExportOriginSchema.safeParse(planOrigin);
    const cover = intakeCoverHintSchema.safeParse(coverHint);
    const use = documentUseSchema.safeParse(documentUse);
    return { ...(base.success ? base.data : createEmptyAffaireIntakeExtractedMetadata()),
      ...(base.success && category.success && { aiCategoryProposal: category.data }),
      ...(plan.success && { planRevisionProof: plan.data }),
      ...(origin.success && { planOrigin: origin.data }),
      ...(use.success && { documentUse: use.data }),
      ...(cover.success && { coverHint: cover.data }) };
  }
  return createEmptyAffaireIntakeExtractedMetadata();
}

/** Source facts belong to the deposit and survive every classification of its bytes. */
export function intakeDocumentSourceMetadata(metadata: AffaireIntakeExtractedMetadata) {
  return {
    ...(metadata.dce && { dce: metadata.dce }),
    ...(metadata.dceScopes && { dceScopes: metadata.dceScopes }),
    ...(metadata.planRevisionProof !== undefined && { planRevisionProof: metadata.planRevisionProof }),
    ...(metadata.planOrigin && { planOrigin: metadata.planOrigin }),
    ...(metadata.coverHint && { coverHint: metadata.coverHint }),
    ...(metadata.documentUse && { documentUse: metadata.documentUse }),
    ...(metadata.consultationRules !== undefined && { consultationRules: metadata.consultationRules }),
  };
}

export function getAffaireIntakeFileExtension(fileName: string): string {
  const trimmed = fileName.trim();
  const lastDot = trimmed.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === trimmed.length - 1) {
    return "";
  }

  return trimmed.slice(lastDot + 1).trim().toLowerCase();
}

export function inferAffaireIntakeMimeType(fileName: string): string | null {
  const extension = getAffaireIntakeFileExtension(fileName);
  return DIRECT_EXTENSION_MIME_TYPES[extension] ?? null;
}

export function getAffaireIntakeFileTypeLabel(fileName: string, mimeType?: string | null) {
  const extension = getAffaireIntakeFileExtension(fileName);
  if (extension) return extension.toUpperCase();
  // Several CAD formats share the same generic binary MIME type.
  const mime = mimeType?.split(";")[0].trim().toLowerCase();
  if (!mime || mime === "application/octet-stream") return "—";
  return AFFAIRE_INTAKE_ALLOWED_EXTENSIONS.find(ext => DIRECT_EXTENSION_MIME_TYPES[ext] === mime)?.toUpperCase() ?? "—";
}

export function isMimeTypeSupportedForAiClassification(mimeType: string | null | undefined) {
  const normalized = mimeType?.trim().toLowerCase() ?? "";
  return (
    normalized === "application/pdf" ||
    normalized === "image/png" ||
    normalized === "image/jpeg" ||
    normalized === "image/webp" ||
    normalized === "text/plain" ||
    normalized === "text/csv"
  );
}

export function sanitizeAffaireIntakeFilename(fileName: string) {
  const normalized = fileName
    .replace(/[\\/]+/g, "-")
    .replace(/[^a-zA-Z0-9._ -]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");

  return normalized.length > 0 ? normalized : "document";
}

/**
 * Whether `path` is the Storage key the dossier wrote for this document in this affaire, as the bucket's policy reads
 * it: the tenant, affaire, upload and document folders, then the file's name (which may have been renamed since).
 * A privileged read of a dossier piece requires it: the policy that checks it for a member does not apply to the server.
 */
export function isAffaireIntakeStorageKey(path: string, document: {
  tenantId: string; projectId: string; uploadId: string | null; documentId: string;
}) {
  // The policy compares the folders with the identifiers' text, which the database writes in lower case.
  const folders = [document.tenantId, document.projectId, document.uploadId, document.documentId].map((id) => id?.toLowerCase());
  const parts = path.split("/");
  return parts.length === 5 && Boolean(document.uploadId) && folders.every((id, index) => parts[index] === id) && parts[4].length > 0;
}

export function buildAffaireIntakeStoragePath(input: {
  tenantId: string;
  projectId: string;
  uploadId: string;
  documentId: string;
  fileName: string;
}) {
  return [
    input.tenantId,
    input.projectId,
    input.uploadId,
    input.documentId,
    sanitizeAffaireIntakeFilename(input.fileName),
  ].join("/");
}

export const AFFAIRE_INTAKE_PROCESSING_LABEL = "Classement des documents en cours";

export const AFFAIRE_INTAKE_ANALYSIS_STALE_MS = 10 * 60_000;

export const AFFAIRE_INTAKE_REANALYSIS_PENDING_ISSUE = "Analyse IA en cours.";

// Only the reservation being classified has a position. A deferred transcription
// keeps the pending marker alone. Never infer the selection size from a page.
export function intakeSelectionPosition(issues?: string[] | null) {
  if (issues?.[0] !== AFFAIRE_INTAKE_REANALYSIS_PENDING_ISSUE) return null;
  const match = /^\[Sélection\] (Pièce ([1-9]\d{0,8}) sur ([1-9]\d{0,8}))$/.exec(issues[1] ?? "");
  return match && Number(match[2]) <= Number(match[3]) ? match[1] : null;
}

// Manual edits, stale retries and Drive recovery all release the same reservation.
// An ordinary warning ("Pièce 2 sur 4") must survive even during transcription.
export function withoutIntakeReservation(issues: string[]) {
  const hasPosition = intakeSelectionPosition(issues) !== null;
  return issues.filter((issue, index) =>
    issue !== AFFAIRE_INTAKE_REANALYSIS_PENDING_ISSUE && !(hasPosition && index === 1));
}

export function isAffaireIntakeReanalysisPending(document: { issues?: string[] | null }) {
  return document.issues?.includes(AFFAIRE_INTAKE_REANALYSIS_PENDING_ISSUE) === true;
}

export function isAffaireIntakeAnalysisStale(document: { classificationStatus?: string | null; classificationUpdatedAt?: string | null; issues?: string[] | null }) {
  const updated = Date.parse(document.classificationUpdatedAt ?? "");
  return (document.classificationStatus === "processing" || isAffaireIntakeReanalysisPending(document)) && Number.isFinite(updated)
    && updated < Date.now() - AFFAIRE_INTAKE_ANALYSIS_STALE_MS;
}

export function isIntakeEmail(fileName: string, mimeType?: string | null) {
  return mimeType?.split(";")[0].trim().toLowerCase() === "message/rfc822" || getAffaireIntakeFileExtension(fileName) === "eml";
}

/** Old uploads may carry a browser-supplied image type. Never send a mail to OCR. */
export function intakeReadingMimeType(document: { file_name: string; mime_type: string | null }) {
  return isIntakeEmail(document.file_name, document.mime_type) ? "message/rfc822"
    : document.mime_type ?? inferAffaireIntakeMimeType(document.file_name) ?? "application/octet-stream";
}

/** The format a stored piece opens as. A piece stored without a type, or with a generic one, is known by its name. */
export function intakeContentType(fileName: string, mimeType: string | null) {
  if (isIntakeEmail(fileName, mimeType)) return "message/rfc822";
  const stored = mimeType?.split(";")[0].trim().toLowerCase();
  return stored && stored !== "application/octet-stream" ? stored
    : inferAffaireIntakeMimeType(fileName) ?? "application/octet-stream";
}

export function getHeuristicAffaireDocumentClassification(input: {
  fileName: string;
  mimeType?: string | null;
}): AffaireIntakeClassificationResult {
  const extension = getAffaireIntakeFileExtension(input.fileName);
  const cadNotice = affaireIntakeCadNotice(input.fileName);
  if (cadNotice) {
    return {
      documentKind: "plans",
      confidence: 0.64,
      issues: [cadNotice],
      extractedMetadata: createEmptyAffaireIntakeExtractedMetadata(),
    };
  }
  // In technical filenames underscores are separators, but RegExp \b treats
  // them as word characters. Normalize accents and separators before matching.
  const normalizedName = input.fileName.trim().toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[_\u2010-\u2015-]+/g, " ");

  if (isIntakeEmail(input.fileName, input.mimeType)) {
    return {
      documentKind: "emails",
      confidence: 0.99,
      issues: [],
      extractedMetadata: createEmptyAffaireIntakeExtractedMetadata(),
    };
  }

  if (["pdf", "xls", "xlsx", "doc", "docx"].includes(extension) && namesCommercialQuote(normalizedName)) {
    return {
      documentKind: "commercial_quote",
      confidence: 0.6,
      issues: ["Le nom évoque un devis. Vérifiez la couverture et le statut de l’offre."],
      extractedMetadata: createEmptyAffaireIntakeExtractedMetadata(),
    };
  }
  if (/\b(?:devis|detail) quantitatif\b/.test(normalizedName) && !/\bdpgf\b/.test(normalizedName)) {
    return { documentKind: "bpu_dqe", confidence: 0.91, issues: [], extractedMetadata: createEmptyAffaireIntakeExtractedMetadata() };
  }
  for (const hint of DOCUMENT_KIND_HINTS) {
    if (hint.patterns.some((pattern) => pattern.test(normalizedName))) {
      return {
        documentKind: hint.kind,
        confidence: hint.defaultConfidence,
        issues: [],
        extractedMetadata: createEmptyAffaireIntakeExtractedMetadata(),
      };
    }
  }

  if (extension === "pdf") {
    return {
      documentKind: "annexes",
      confidence: 0.42,
      issues: ["Classification heuristique faible: pièce PDF non identifiee clairement."],
      extractedMetadata: createEmptyAffaireIntakeExtractedMetadata(),
    };
  }

  return {
    documentKind: "a_classer",
    confidence: 0.35,
    issues: ["Aucun signal fort detecte dans le nom du fichier."],
    extractedMetadata: createEmptyAffaireIntakeExtractedMetadata(),
  };
}

export function mergeAffaireDocumentClassificationWithHeuristic(input: {
  aiResult: AffaireIntakeClassificationResult;
  heuristicResult: AffaireIntakeClassificationResult;
}) {
  if (
    input.aiResult.documentKind === "a_classer" &&
    input.heuristicResult.documentKind !== "a_classer" &&
    input.heuristicResult.confidence >= 0.8
  ) {
    return {
      documentKind: input.heuristicResult.documentKind,
      confidence: clampConfidence(
        Math.max(input.aiResult.confidence, input.heuristicResult.confidence)
      ),
      issues: [
        ...input.aiResult.issues,
        "Le nom du fichier a été retenu comme signal principal pour la catégorie.",
      ],
      extractedMetadata: input.aiResult.extractedMetadata,
    } satisfies AffaireIntakeClassificationResult;
  }

  return {
    ...input.aiResult,
    confidence: clampConfidence(input.aiResult.confidence),
  } satisfies AffaireIntakeClassificationResult;
}

export function deriveAffaireIntakeClassificationStatus(input: {
  documentKind: AffaireIntakeDocumentKind;
  confidence: number | null | undefined;
  hasHardFailure?: boolean;
}) {
  if (input.hasHardFailure) {
    return "failed" satisfies AffaireIntakeClassificationStatus;
  }

  const confidence = clampConfidence(input.confidence ?? 0);
  if (input.documentKind === "a_classer") {
    return "ambiguous" satisfies AffaireIntakeClassificationStatus;
  }

  if (confidence < 0.65) {
    return "ambiguous" satisfies AffaireIntakeClassificationStatus;
  }

  return "classified" satisfies AffaireIntakeClassificationStatus;
}

export const AFFAIRE_INTAKE_AWAITING_LAUNCH_LABEL = "En attente de lancement";

export function isAffaireIntakeDocumentAwaitingLaunch(document: AffaireIntakeReviewableDocument) {
  return document.uploadStatus === "uploaded" && document.classificationStatus === "awaiting_launch";
}

export function isAffaireIntakeDocumentProcessing(
  document: AffaireIntakeReviewableDocument
) {
  if (document.classificationStatus === "awaiting_launch") return false;
  if (
    isAffaireIntakeReanalysisPending(document) ||
    document.classificationStatus === "queued" ||
    document.classificationStatus === "processing"
  ) {
    return true;
  }

  const category = document.detectedCategory ?? document.documentKind ?? "a_classer";
  const issuesCount = document.issues?.length ?? 0;

  return (
    (document.confidence ?? 0) === 0 &&
    category === "a_classer" &&
    issuesCount === 0
  );
}

export function isAffaireIntakeDocumentNeedingReview(
  document: AffaireIntakeReviewableDocument
) {
  if (document.classificationStatus) {
    return (
      !isAffaireIntakeDocumentProcessing(document) &&
      (document.classificationStatus === "ambiguous" ||
        document.classificationStatus === "failed")
    );
  }

  const category = document.detectedCategory ?? document.documentKind ?? "a_classer";
  return (
    !isAffaireIntakeDocumentProcessing(document) &&
    (category === "a_classer" || clampConfidence(document.confidence ?? 0) < 0.65)
  );
}

/**
 * Where the dossier of an affaire stands: empty, pieces to review, pieces being classified, a brief to confirm, or
 * « Dossier confirmé ». The presence of plans is not part of it. The automatic start of the takeoff decides by it on the
 * server; the affaire's journey panel still keeps its own copy (AffaireJourneyPanel.model.ts).
 */
export type AffaireDossierState = "awaiting_launch" | "empty" | "to_review" | "processing" | "brief_to_confirm" | "confirmed";

export function getAffaireDossierState(input: {
  documents: ReadonlyArray<AffaireIntakeReviewableDocument>;
  briefStatus: string | null | undefined;
}): AffaireDossierState {
  if (input.documents.length === 0) return "empty";
  if (input.documents.some(isAffaireIntakeDocumentAwaitingLaunch)) return "awaiting_launch";
  if (input.documents.some(isAffaireIntakeDocumentNeedingReview)) return "to_review";
  if (input.documents.some(isAffaireIntakeDocumentProcessing)) return "processing";
  return input.briefStatus === "confirme" ? "confirmed" : "brief_to_confirm";
}

export function deriveAffaireIntakeUploadStatusFromDocuments(
  documents: AffaireIntakeWorkspaceDocumentSummary[]
) {
  const uploadedDocuments = documents.filter(
    (document) => document.uploadStatus === "uploaded"
  );

  if (uploadedDocuments.length === 0) {
    return "failed" satisfies AffaireIntakeUploadStatus;
  }

  if (
    uploadedDocuments.some(
      (document) =>
        document.classificationStatus === "queued" ||
        document.classificationStatus === "processing"
    )
  ) {
    return "processing" satisfies AffaireIntakeUploadStatus;
  }

  if (
    uploadedDocuments.every(
      (document) => document.classificationStatus === "classified"
    )
  ) {
    return "ready" satisfies AffaireIntakeUploadStatus;
  }

  if (
    uploadedDocuments.every((document) => document.classificationStatus === "failed")
  ) {
    return "failed" satisfies AffaireIntakeUploadStatus;
  }

  return "partial_failure" satisfies AffaireIntakeUploadStatus;
}

export function buildAffaireIntakeMissingPieces(
  documents: AffaireIntakeWorkspaceDocumentSummary[]
): AffaireIntakeWorkspaceMissingPiece[] {
  const presentKinds = new Set(
    documents
      .filter((document) => document.uploadStatus === "uploaded")
      .filter((document) => document.classificationStatus === "classified")
      .map((document) => document.documentKind)
      .filter((kind) => kind !== "a_classer")
  );

  const missingPieces: AffaireIntakeWorkspaceMissingPiece[] = [];

  if (!presentKinds.has("dpgf")) {
    missingPieces.push({
      code: "missing_dpgf",
      label: "DPGF manquant",
      severity: "warning",
    });
  }

  if (!presentKinds.has("plans")) {
    missingPieces.push({
      code: "missing_plans",
      label: "Plans manquants",
      severity: "warning",
    });
  }

  if (!presentKinds.has("cctp")) {
    missingPieces.push({
      code: "missing_cctp",
      label: "CCTP non détecté",
      severity: "warning",
    });
  }

  // A classified DPGF can be the only price schedule required. An additional
  // BPU/DQE must come from the consultation rules or an explicit human decision.
  if (!presentKinds.has("bpu_dqe") && !presentKinds.has("dpgf")) {
    missingPieces.push({
      code: "missing_bpu_dqe",
      label: "BPU / DQE non détecté",
      severity: "warning",
    });
  }

  return missingPieces;
}

function getAffaireIntakeMissingPieceKind(
  piece: Pick<AffaireIntakeWorkspaceMissingPiece, "code">
) {
  return AFFAIRE_INTAKE_MISSING_PIECE_KIND_BY_CODE[piece.code] ?? null;
}

function getAffaireIntakeReviewProbableKinds(
  document: Pick<AffaireIntakeReviewableDocument, "fileName" | "detectedCategory" | "documentKind">
) {
  const kinds = new Set<AffaireIntakeDocumentKind>();
  const persistedKind = document.detectedCategory ?? document.documentKind ?? null;

  if (persistedKind && persistedKind !== "a_classer") {
    kinds.add(persistedKind);
  }

  const extension = document.fileName?.split(".").pop()?.trim().toLowerCase() ?? "";
  if (["xlsx", "xls", "csv"].includes(extension)) {
    kinds.add("dpgf");
    kinds.add("bpu_dqe");
  } else if (extension === "pdf") {
    kinds.add("plans");
    kinds.add("cctp");
  } else if (["doc", "docx"].includes(extension)) {
    kinds.add("cctp");
  } else if (["png", "jpg", "jpeg", "gif", "svg", "webp"].includes(extension)) {
    kinds.add("plans");
  }

  return [...kinds];
}

function getAffaireIntakeProvisionalMissingPieceIndexes(input: {
  missingPieces: AffaireIntakeWorkspaceMissingPiece[];
  reviewDocuments: Pick<
    AffaireIntakeReviewableDocument,
    "fileName" | "detectedCategory" | "documentKind"
  >[];
}) {
  const matchableMissingPieces = input.missingPieces
    .map((piece, index) => {
      const kind = getAffaireIntakeMissingPieceKind(piece);
      return kind
        ? {
            index,
            kind,
            severity: piece.severity,
          }
        : null;
    })
    .filter((piece): piece is NonNullable<typeof piece> => piece !== null);

  if (matchableMissingPieces.length === 0 || input.reviewDocuments.length === 0) {
    return new Set<number>();
  }

  const reviewCandidates = input.reviewDocuments.map((document) => {
    const probableKinds = getAffaireIntakeReviewProbableKinds(document);

    return matchableMissingPieces
      .filter((piece) => probableKinds.includes(piece.kind))
      .sort((left, right) => {
        if (left.severity !== right.severity) {
          return left.severity === "critical" ? -1 : 1;
        }

        const leftRank = probableKinds.indexOf(left.kind);
        const rightRank = probableKinds.indexOf(right.kind);
        if (leftRank !== rightRank) {
          return leftRank - rightRank;
        }

        return left.index - right.index;
      });
  });

  type MatchScore = {
    matchedCount: number;
    criticalMatchedCount: number;
    matchedIndexes: number[];
  };

  const cache = new Map<string, MatchScore>();

  const compareScores = (left: MatchScore, right: MatchScore) => {
    if (left.matchedCount !== right.matchedCount) {
      return left.matchedCount - right.matchedCount;
    }

    if (left.criticalMatchedCount !== right.criticalMatchedCount) {
      return left.criticalMatchedCount - right.criticalMatchedCount;
    }

    return 0;
  };

  const solve = (reviewIndex: number, usedMask: number): MatchScore => {
    if (reviewIndex >= reviewCandidates.length) {
      return {
        matchedCount: 0,
        criticalMatchedCount: 0,
        matchedIndexes: [],
      };
    }

    const cacheKey = `${reviewIndex}:${usedMask}`;
    const cached = cache.get(cacheKey);
    if (cached) {
      return cached;
    }

    let bestScore = solve(reviewIndex + 1, usedMask);

    for (const candidate of reviewCandidates[reviewIndex]) {
      const bit = 1 << candidate.index;
      if ((usedMask & bit) !== 0) {
        continue;
      }

      const nextScore = solve(reviewIndex + 1, usedMask | bit);
      const candidateScore: MatchScore = {
        matchedCount: nextScore.matchedCount + 1,
        criticalMatchedCount:
          nextScore.criticalMatchedCount +
          (candidate.severity === "critical" ? 1 : 0),
        matchedIndexes: [candidate.index, ...nextScore.matchedIndexes],
      };

      if (compareScores(candidateScore, bestScore) > 0) {
        bestScore = candidateScore;
      }
    }

    cache.set(cacheKey, bestScore);
    return bestScore;
  };

  return new Set(solve(0, 0).matchedIndexes);
}

export function buildAffaireIntakeReadinessSnapshot(input: {
  documents: AffaireIntakeReviewableDocument[];
  missingPieces?: AffaireIntakeWorkspaceMissingPiece[];
}): AffaireIntakeReadinessSnapshot {
  const uploadedDocuments = input.documents.filter(
    (document) => (document.uploadStatus ?? "uploaded") === "uploaded"
  );
  const missingPieces =
    input.missingPieces ??
    buildAffaireIntakeMissingPieces(
      uploadedDocuments.map((document) => ({
        uploadStatus: document.uploadStatus ?? "uploaded",
        classificationStatus: document.classificationStatus ?? "ambiguous",
        documentKind:
          document.detectedCategory ?? document.documentKind ?? "a_classer",
      }))
    );
  const reviewDocuments = uploadedDocuments.filter((document) =>
    isAffaireIntakeDocumentNeedingReview(document)
  );
  const provisionalMissingPieceIndexes = getAffaireIntakeProvisionalMissingPieceIndexes({
    missingPieces,
    reviewDocuments,
  });
  const provisionalMissingPieces = missingPieces.filter((_, index) =>
    provisionalMissingPieceIndexes.has(index)
  );
  const criticalMissingPiecesCount = missingPieces.filter(
    (piece) => piece.severity === "critical"
  ).length;
  const provisionalCriticalMissingPiecesCount = provisionalMissingPieces.filter(
    (piece) => piece.severity === "critical"
  ).length;
  const reviewDocumentsCount = reviewDocuments.length;
  const missingPiecesCount = missingPieces.length;
  const provisionalMissingPiecesCount = provisionalMissingPieces.length;
  const confirmedMissingPiecesCount =
    missingPiecesCount - provisionalMissingPiecesCount;
  const confirmedCriticalMissingPiecesCount =
    criticalMissingPiecesCount - provisionalCriticalMissingPiecesCount;
  const reviewCouldLiftCriticalMissing =
    provisionalCriticalMissingPiecesCount > 0;

  return {
    reviewDocumentsCount,
    missingPiecesCount,
    criticalMissingPiecesCount,
    provisionalMissingPiecesCount,
    provisionalCriticalMissingPiecesCount,
    confirmedMissingPiecesCount,
    confirmedCriticalMissingPiecesCount,
    reviewCouldLiftCriticalMissing,
    reviewBeforeMissing: reviewDocumentsCount > 0 && reviewCouldLiftCriticalMissing,
    dominantAction:
      reviewDocumentsCount > 0
        ? "review"
        : missingPiecesCount > 0
          ? "missing"
          : "none",
    hubReadinessImpact:
      criticalMissingPiecesCount > 0
        ? "critical"
        : missingPiecesCount > 0
          ? "warning"
          : "none",
  };
}

export function normalizeAffaireIntakeTextList(
  values: ReadonlyArray<string | null | undefined>,
  options: {
    maxItems: number;
    maxLength: number;
  }
) {
  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const rawValue of values) {
    const value = typeof rawValue === "string" ? rawValue.trim() : "";
    if (!value) {
      continue;
    }

    const nextValue = value.slice(0, options.maxLength).trim();
    const dedupeKey = nextValue.toLowerCase();
    if (!nextValue || seen.has(dedupeKey)) {
      continue;
    }

    seen.add(dedupeKey);
    normalized.push(nextValue);

    if (normalized.length >= options.maxItems) {
      break;
    }
  }

  return normalized;
}

export function resolveAffairePreliminaryStructureCapability(input: {
  briefDraft?: AffairePreliminaryStructureBrief | null;
  documents?: ReadonlyArray<AffairePreliminaryStructureWorkspaceDocument> | null;
}): AffairePreliminaryStructureCapability {
  const briefDraft = input.briefDraft ?? null;
  const documents = [...(input.documents ?? [])];
  const sources: AffairePreliminaryStructureSource[] = [];
  const briefLots =
    briefDraft?.status === "confirme"
      ? normalizeAffaireIntakeTextList(briefDraft.lots, {
          maxItems: 20,
          maxLength: 160,
        })
      : [];

  if (briefDraft?.status === "confirme") {
    sources.push({
      kind: "confirmed_brief",
      availability: "ready",
      label: "Brief confirme",
      detail:
        briefLots.length > 0
          ? `${briefLots.length} lot(s) du brief restent reutilisables pour ouvrir une structure préliminaire.`
          : "Le brief confirme reste la référence de travail, même sans lot explicite.",
      availableLots: briefLots,
      documentId: null,
      fileName: null,
    });
  }

  const primaryCctp =
    documents.find(
      (document) =>
        document.detectedCategory === "cctp" &&
        document.classificationStatus === "classified" &&
        (document.uploadStatus == null || document.uploadStatus === "uploaded") &&
        document.documentPriority === "primary"
    ) ??
    documents.find(
      (document) =>
        document.detectedCategory === "cctp" &&
        document.classificationStatus === "classified" &&
        (document.uploadStatus == null || document.uploadStatus === "uploaded")
    ) ??
    null;

  if (primaryCctp) {
    const cctpLots = normalizeAffaireIntakeTextList(
      primaryCctp.extractedMetadata?.detectedLots ?? [],
      {
        maxItems: 20,
        maxLength: 160,
      }
    );

    sources.push({
      kind: "primary_cctp",
      availability: cctpLots.length > 0 ? "ready" : "limited",
      label: "CCTP principal",
      detail:
        cctpLots.length > 0
          ? `${primaryCctp.fileName ?? "CCTP principal"} expose ${cctpLots.length} lot(s) detecte(s) reutilisables pour une structure préliminaire.`
          : `${primaryCctp.fileName ?? "CCTP principal"} est bien principal, mais ne remonte pas encore de lot defendable pour ouvrir la structure automatiquement.`,
      availableLots: cctpLots,
      documentId: primaryCctp.documentId ?? null,
      fileName: primaryCctp.fileName ?? null,
    });
  }

  const availableLots = normalizeAffaireIntakeTextList(
    sources.flatMap((source) => source.availableLots),
    {
      maxItems: 20,
      maxLength: 160,
    }
  );
  const readySources = sources.filter((source) => source.availability === "ready");

  return {
    canOpen: readySources.length > 0,
    primarySourceKind: readySources[0]?.kind ?? null,
    availableLots,
    sources,
  };
}
