import { recoverySchema } from "@/lib/takeoff/reading-recovery";
import { readingIssues } from "@/lib/takeoff/reading-interruption";
import { z } from "zod";

export { AFFAIRE_ANALYSIS_PROGRESS_PATH } from "@/lib/affaires/analysis-progress-path";

export const analysisProgressCursorSchema = z.string().min(1).max(2048).regex(/^[A-Za-z0-9_-]+$/);
const timestamp = z.iso.datetime({ offset: true });

const analysisProgressLineSchema = z.object({
  id: z.string(),
  kind: z.enum(["dossier", "takeoff"]),
  state: z.enum(["reading", "waiting", "finished"]),
  status: z.string(),
  detail: z.string().nullable(),
  attention: z.enum(["documents", "classification", "request", "review"]).optional(),
  readings: z.array(z.object({
    name: z.string(),
    state: z.enum(["waiting", "running", "failed", "stopped", "review", "sent"]),
    label: z.string(),
    reason: z.string().optional(),
    issue: z.enum(readingIssues).optional(),
    replaced: z.boolean().optional(),
    reviewHref: z.string().startsWith("/dashboard/affaires/").optional(),
    recovery: recoverySchema.optional(),
    rereadJobId: z.uuid().optional(),
    steps: z.array(z.object({
      title: z.string(), state: z.enum(["done", "current", "stopped", "next", "partial"]), time: z.string().optional(),
    })).optional(),
  })).optional().describe("Étape réelle de chaque lecture visible, ou une seule ligne pour une analyse groupée."),
  href: z.string(),
  updatedAt: timestamp,
  completionKeys: z.array(z.string()),
});

const analysisProgressAffaireSchema = z.object({
  id: z.string(),
  name: z.string(),
  lines: z.array(analysisProgressLineSchema),
});

const analysisProgressSchema = z.object({
  viewer: z.object({ tenantId: z.string(), userId: z.string() }),
  observedAt: timestamp,
  nextCursor: analysisProgressCursorSchema.nullable(),
  affaires: z.array(analysisProgressAffaireSchema),
  controls: z.array(z.object({
    itemId: z.uuid(), jobId: z.uuid(), projectId: z.uuid(), name: z.string(), designation: z.string(),
    answerId: z.uuid().optional().describe("Réponse du poste sur ce plan, en cas de lecture avec liste."),
    check: z.enum(["running", "matched", "different", "uncertain", "failed"]).optional()
      .describe("État du dernier contrôle IA demandé pour ce seul ouvrage."),
  })).max(40).optional().describe("Ouvrages dont le contrôle reste à traiter, sur la première page, même après consultation du métré."),
  moreControls: z.boolean().optional(),
  questions: z.array(z.object({
    projectId: z.uuid(), name: z.string(), key: z.string().regex(/^[a-f0-9]{24}$/),
    target: z.object({ kind: z.enum(["job", "request"]), id: z.uuid() }),
  })).optional().describe("Questions du métré en attente, toutes affaires accessibles, sur la première page."),
});

export const analysisProgressResponseSchema = z.object({ ok: z.literal(true), data: analysisProgressSchema });

export type AnalysisProgress = z.infer<typeof analysisProgressSchema>;
export type ControlAddress = NonNullable<AnalysisProgress["controls"]>[number];
export type AnalysisProgressLine = z.infer<typeof analysisProgressLineSchema>;
