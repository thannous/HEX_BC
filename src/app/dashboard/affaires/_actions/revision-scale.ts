"use server";

import { createHash } from "node:crypto";
import { z } from "zod";
import { readAffaireDocumentPreview } from "@/lib/affaires/intake-document-preview";
import { runSafeTakeoffAction } from "@/lib/takeoff/action-errors-server";
import { extractVectorPage } from "@/lib/takeoff/vectors/extraction";
import { cartoucheScale } from "@/lib/takeoff/vectors/scale";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";

const reference = z.strictObject({
  projectId: z.uuid(),
  documentId: z.uuid(),
  page: z.int().positive(),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
});
/** Resolve the same authorized PDF bytes and use the worker's dimension checks before carrying a quantity. */
export async function inspectRevisionScale(input: z.infer<typeof reference>) {
  return runSafeTakeoffAction(async () => {
    const args = reference.parse(input);
    const doc = await readAffaireDocumentPreview(args.projectId, args.documentId, false);
    const bytes = new Uint8Array(doc.bytes);
    if (createHash("sha256").update(bytes).digest("hex") !== args.hash)
      throw Error("La source du nouvel indice a changé.");
    const page = await extractVectorPage(bytes, args.page);
    const { scale } = readVectorPage(page);
    const denominator =
      (scale.status === "verified" || scale.status === "format") &&
      !scale.calibration?.multiple_scales &&
      !cartoucheScale(page.texts).multipleScales
        ? scale.denominator
        : null;
    const scaleStatus: "verified" | "format" | null =
      denominator !== null && (scale.status === "verified" || scale.status === "format")
        ? scale.status
        : null;
    return {
      width: page.width,
      height: page.height,
      denominator,
      scaleStatus,
    };
  });
}
