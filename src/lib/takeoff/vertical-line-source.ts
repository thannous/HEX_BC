import { z } from "zod";
import { verticalSource } from "./vertical-send-contracts";

export const verticalLineSource = z.object({
  project_id: z.uuid(), item_id: z.uuid(), version_id: z.uuid(), receipt_id: z.uuid(),
  reference: z.number().nullable().optional(), vertical: verticalSource, plans: z.array(z.object({
    job_id: z.uuid().nullable(), kind: z.string(), quantity: z.number(), unit: z.string().nullable(),
  }).refine(part => part.kind === "historique" || part.unit !== null, { path: ["unit"] })), quantity: z.number(), unit: z.string().nullable(),
});
export type VerticalLineSource = z.infer<typeof verticalLineSource>;

export function verticalLineProof(metadata: unknown) {
  const source = z.object({ takeoff_vertical_proof: verticalLineSource }).safeParse(metadata);
  return source.success ? source.data.takeoff_vertical_proof : null;
}

export function verticalProofLinks(proof: VerticalLineSource) {
  const base = `/dashboard/affaires/${proof.project_id}/takeoff`;
  return { poste: `${base}?poste=${proof.item_id}`, rubrique: `${base}/liaisons-verticales` };
}

export function describeVerticalProof(proof: VerticalLineSource) {
  const source = proof.vertical;
  return { poste: proof.item_id, reference_dpgf:proof.reference ?? null, recu: proof.receipt_id, total_ligne: proof.quantity, unite: proof.unit,
    verticale: { revision: source.revision, quantite: source.quantity, unite: source.unit, mesure: source.measure,
      gaine: source.shaft_number, lignes: source.lines, reperes: source.marks?.slice(0,8) ?? [], nombre_reperes: source.marks?.length ?? null, troncons_omis: source.left_out_count },
    plans: proof.plans.map(p => ({ metre: p.job_id, nature: p.kind, quantite: p.quantity, unite: p.unit })),
    liens: verticalProofLinks(proof) };
}
