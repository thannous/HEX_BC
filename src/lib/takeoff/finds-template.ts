import { z } from "zod";

import { itemTemplateDefinitionSchema, itemTemplateLineSchema } from "./item-template";

const article = z.object({
  label: itemTemplateLineSchema.shape.label,
  unit: z.string().trim().min(1, "Renseignez l’unité de chaque article.").max(16, "Unité : 16 caractères au plus."),
  qualifiers: itemTemplateLineSchema.shape.qualifiers.pick({ network: true, material: true, diameter: true }).default({}),
}).strict();

export const findsTemplateArticlesSchema = z.array(article).min(1, "Sélectionnez un article.")
  .max(1000, "Un gabarit compte au plus 1 000 postes.");

export const findsTemplateSaveSchema = z.object({
  intent: z.uuid(),
  destination: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("new"), title: itemTemplateDefinitionSchema.shape.title }).strict(),
    z.object({ kind: z.literal("existing"), id: z.uuid(), revision: z.number().int().positive() }).strict(),
  ]),
  articles: findsTemplateArticlesSchema,
}).strict();

export type FindsTemplateArticle = z.input<typeof article>;
export type FindsTemplateSave = z.input<typeof findsTemplateSaveSchema>;
