import { z } from "zod";
import { pageIdentity } from "./model";

export const detectionRequest = z.strictObject({
  building: z.string().max(120),
  page: pageIdentity,
});
const point = z.object({ x: z.number(), y: z.number() });
const stamp = z.object({ id: z.uuid(), revision: z.int().positive() });
const passage = z.object({
  point,
  framePoint: point,
  // A circle is a riser drawn at its true width: its tags say that it goes on through the ceiling, comes from the floor.
  kind: z.enum(["arrow", "ring", "circle"]),
  up: z.boolean().optional(),
  down: z.boolean().optional(),
  label: z.string().nullable(),
  nature: z.string(),
  number: z.string().nullable(),
  diameter: z.string().nullable(),
  material: z.string().nullable(),
  warning: z.string().nullable(),
});
export const detectionResult = z.object({
  status: z.enum(["vector", "scan", "drawn_letters"]),
  calage: stamp,
  frame: stamp,
  register_revision: z.int(),
  stack_revision: z.int(),
  candidates: z.array(passage),
});
export type Passage = z.infer<typeof passage>;
