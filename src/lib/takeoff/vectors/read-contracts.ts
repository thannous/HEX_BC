import { z } from "zod";
import { CONFIDENCE_DOUBT_CODES, RULE_NOT_APPLIED } from "@/lib/takeoff/confidence-doubts";
import { pipeTraceSheetSchema } from "@/lib/takeoff/pipe-trace-contracts";

import { surfaceDeductionReportSchema, surfaceDeductionSheetSchema } from "@/lib/takeoff/surface-deduction-contracts";

import { VectorItemGeometrySchema, VectorPageRecordSchema } from "@/lib/takeoff/vectors/persistence";

// Response of GET /api/takeoff/jobs/{jobId}/vector-pages (TI-662): the pages a
// job read from its vectors and the geometry of their measured items, for the
// review viewer. Shared by the route, its client and the OpenAPI registry.

/** Pages and geometries a job shows at most, and centreline segments (or room polygon edges) across them (a response of a few MB). */
export const TAKEOFF_VECTOR_READ_LIMITS = { pages: 200, geometries: 5000, segments: 200_000 } as const;

export const takeoffVectorReadingResponseSchema = z.object({
  job_id: z.string().uuid(),
  /**
   * Signed URL (10 min) of the PDF the job was created with, for its pages read
   * without a plan file (plan_file_id null). Null for a plan-set job, whose
   * pages go through their plan files, or when the file is unavailable.
   */
  source_download_url: z.string().url().nullable(),
  /**
   * The plan pages are drawn from the bytes the takeoff attested (GET
   * /api/takeoff/jobs/{jobId}/vector-plans/{fileId}), never from the plan
   * centre's current file: a takeoff of an affaire, before and after its send.
   */
  attested_plans: z.boolean().default(false),
  pages: z.array(z.object({
    id: z.string().uuid(),
    plan_file_id: z.string().uuid().nullable(),
    source_file_name: z.string().nullable(),
    source_page: z.number().int().positive(),
    source_sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    reading: VectorPageRecordSchema,
    pipe_trace_sheet: pipeTraceSheetSchema.optional(),
    surface_sheet: surfaceDeductionSheetSchema.optional(),
    items: z.array(z.object({
      takeoff_item_id: z.string().uuid(),
      geometry: VectorItemGeometrySchema,
      /** Present only for an included takeoff item the member can read. */
      dxf_label: z.string().optional(),
      /** Whether the takeoff item is excluded now (reviewed), when the member can read it. */
      is_excluded: z.boolean().optional(),
      /** The included takeoff item's quantity and unit as they now are (a review may have corrected them). */
      current_quantity: z.object({ quantity: z.number().finite(), unit: z.string() }).strict().optional(),
      /**
       * The doubts the reader recorded on the included vector line (confidence-doubts.ts), every one, retained or not;
       * RULE_NOT_APPLIED for a network line read before the rule.
       */
      confidence_doubts: z.array(z.enum([...CONFIDENCE_DOUBT_CODES, RULE_NOT_APPLIED])).optional(),
      /** An included measured contribution linked to this surface at the current revision. */
      bound_surface_label: z.string().optional(),
      /** Finish tag recorded on a validated room outline item (e.g. "LVT-1"), when present. */
      finish_tag: z.string().optional(),
      /** Present only for an included room outline item editable via `/room-outlines` (`update` / `remove`). */
      room_outline: z.object({
        updated_at: z.iso.datetime({ offset: true }),
        note: z.string().nullable(),
      }).strict().optional(),
      pipe_trace_excluded: z.literal(true).optional(),
      can_deduct_surface: z.literal(true).optional(),
      surface_scale_usable: z.boolean().optional(),
      surface_deductions: surfaceDeductionReportSchema.optional(),
    }).strict()),
  }).strict()).max(TAKEOFF_VECTOR_READ_LIMITS.pages),
}).strict();

export type TakeoffVectorReadingResponse = z.infer<typeof takeoffVectorReadingResponseSchema>;
