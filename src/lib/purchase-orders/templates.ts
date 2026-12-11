import { PURCHASE_ORDER_PALETTE_V1 } from "@/lib/documents/document-theme";
import { previewTemplate } from "./template-display";
import { z } from "zod";

// V1 is also the decoder for saved orders. New defaults must use a new
// version, never reinterpret an existing preset with today's settings.
const preset = z.enum(["classic", "visa", "compact"]);
const identifier = z.string().regex(/^[a-z0-9-]{1,48}$/);
const hex = z.string().regex(/^#[0-9a-f]{6}$/i);
// Match PostgreSQL char_length even for characters represented by surrogate pairs.
const field = (max: number, min = 0) => z.string().trim().min(min).refine(value => Array.from(value).length <= max);
const text = field(100);
const company = z.object({
  name: field(200, 1),
  address: text, phone: text, seat: text, form: text, capital: text,
  siren: text, registry: text, siret: text, vat: text, additional: text,
  logo: z.union([z.literal(""), z.literal("hydro-v1"),
    z.string().max(220000).regex(/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/)]),
}).strict();
const model = z.object({
  id: identifier, title: field(48, 1),
  layout: preset, ink: hex, accent: hex,
  message: field(240, 1),
}).strict();
export const bankSchema = z.object({
  company, preferred: identifier, models: z.array(model).min(1).max(20),
}).strict().refine(b => new Set(b.models.map(m => m.id)).size === b.models.length &&
  b.models.some(m => m.id === b.preferred));
export const choiceSchema = z.object({
  tenantId: z.string().uuid(), revision: z.number().int().nonnegative(), id: identifier,
}).strict();
export type OrderBank = z.infer<typeof bankSchema>;
export type OrderChoice = z.infer<typeof choiceSchema>;
export type OrderTemplate = { version: 1; company: OrderBank["company"]; model: OrderBank["models"][number] };
export type CompanyBank = { bank: OrderBank; tenantId: string; revision: number };

function factoryV1(name: string, hydro: boolean): OrderBank {
  const colors = PURCHASE_ORDER_PALETTE_V1.classic;
  return {
    company: hydro ? {
      name: "HYDRO EXPRESS", form: "SAS", capital: "25 000", registry: "Paris", siren: "500 735 022",
      address: "29 bis, rue de la Prairie, 78120 Rambouillet", phone: "01 30 46 29 98 · 06 62 19 54 53",
      seat: "17 rue Dupin, 75006 Paris", siret: "500 735 022 00021", vat: "FR28500735022",
      logo: "hydro-v1", additional: "",
    } : {
      name, form: "", capital: "", registry: "", siren: "", address: "", phone: "",
      seat: "", siret: "", vat: "", logo: "", additional: "",
    },
    preferred: "classic",
    models: [
      { id: "classic", title: "Classique", layout: "classic", ...colors,
        message: "Merci de confirmer la prise en compte de cette commande et la date prévue. Rappelez la référence du bon sur votre facture." },
      { id: "visa", title: "Chantier avec visa", layout: "visa", ...colors,
        message: "Merci de nous retourner ce bon daté et signé et de confirmer la date d’intervention." },
      { id: "compact", title: "Achats détaillés", layout: "compact", ...PURCHASE_ORDER_PALETTE_V1.compact,
        message: "Merci de confirmer les quantités disponibles et la date de livraison en rappelant la référence de ce bon." },
    ],
  };
}

const seed = z.object({ tenantName: z.string(), hydro: z.boolean() });
const storedBank = seed.extend({ tenantId: z.string().uuid(), revision: z.number().int().nonnegative(), bank: bankSchema.nullable() });
export function readBank(value: unknown): CompanyBank {
  const { tenantId, revision, bank, tenantName, hydro } = storedBank.parse(value);
  return { tenantId, revision, bank: bank ?? factoryV1(tenantName, hydro) };
}

const stored = z.union([
  seed.extend({ version: z.literal(1), preset }),
  z.object({ version: z.literal(1), company, model }),
]);
export function readOrderTemplate(value: unknown): OrderTemplate | null {
  if (value == null) return null;
  const snapshot = stored.parse(value);
  return "preset" in snapshot
    ? previewTemplate(factoryV1(snapshot.tenantName, snapshot.hydro), snapshot.preset)
    : snapshot;
}
