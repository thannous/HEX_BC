import { z } from "zod";

export const projectType = z.enum(["building", "house", "factory", "office", "renovation"]);
export type ProjectType = z.infer<typeof projectType>;

export const tenderFields = {
  projectType: projectType.nullish(),
  lotName: z.string().trim().max(120, "Le lot est limité à 120 caractères.").nullish(),
  submissionDeadlineAt: z.string().datetime({ offset: true, message: "Date de remise invalide." }).nullish(),
};

type Tender = z.infer<z.ZodObject<typeof tenderFields>>;

export function tenderColumns(details: Tender) {
  return {
    ...(details.projectType === undefined ? {} : { project_type: details.projectType }),
    ...(details.lotName === undefined ? {} : { lot_name: details.lotName?.trim() || null }),
    ...(details.submissionDeadlineAt === undefined ? {} : { submission_deadline_at: details.submissionDeadlineAt }),
  };
}

export function readTender(row: {
  project_type?: string | null;
  lot_name?: string | null;
  submission_deadline_at?: string | null;
}) {
  return {
    projectType: projectType.safeParse(row.project_type).data ?? null,
    lotName: row.lot_name ?? null,
    submissionDeadlineAt: row.submission_deadline_at ?? null,
  };
}

export type TenderInsert = ReturnType<typeof tenderColumns> & {
  customer_id?: string;
  customer_contact_id?: string | null;
};
