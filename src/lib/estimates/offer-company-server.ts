import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ServerSupabaseClient } from "@/lib/auth/tenant-context";
import { readBank } from "@/lib/purchase-orders/templates";
import { parseOfferCompany } from "./offer-contract-core";
import { loadVerifiedOfferDocument } from "./offer-document";

type Scope = { supabase: ServerSupabaseClient; tenantId: string };

const address = (line: string) => ({ street: line, postalCode: "", city: "" });
const unavailable = {
  name: "Identité de l’entreprise indisponible", logo: "", tagline: "",
  address: address(""), registeredOffice: address(""),
  phone: { landline: "", mobile: "" }, legal: { siret: "", vat: "" },
};
const oneLine = (value: string) => value.replace(/\s+/gu, " ").trim();

/** Resolve the preset once and check the JPEG before including it in a seal.
 * A missing or unreadable logo leaves the company name visible. */
async function resolveLogo(value: string) {
  if (!value) return "";
  try {
    const bytes = value === "hydro-v1"
      ? await readFile(path.join(process.cwd(), "public", "order-hydro-v1.jpg"))
      : Buffer.from(value.slice("data:image/jpeg;base64,".length), "base64");
    if (bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) return "";
    const { PDFDocument } = await import("pdf-lib");
    const image = await (await PDFDocument.create()).embedJpg(Uint8Array.from(bytes));
    if (!image.width || !image.height) return "";
    return "data:image/jpeg;base64," + bytes.toString("base64");
  } catch {
    return "";
  }
}

/** Same authenticated company as the profile. Only the public document fields
 * travel with a quote, never the template library or a mutable image URL. */
export async function loadOfferCompany({ supabase, tenantId }: Scope) {
  const { data, error } = await supabase.rpc("read_order_template_bank", { p_tenant_id: tenantId });
  if (error) throw new Error("Lecture de l’identité de l’entreprise impossible.");
  const library = readBank(data);
  if (library.tenantId !== tenantId) throw new Error("L’entreprise du devis a changé.");
  const c = library.bank.company;
  const [landline, ...mobile] = oneLine(c.phone).split(" · ");
  const capital = c.capital ? (c.form ? " au capital de " : "Capital de ") + c.capital + " €" : "";
  // Freeze public registration details in the existing legal line. Never read
  // the live profile when rendering a historical snapshot.
  const companyTemplate = typeof data === "object" && data !== null && "hydro" in data && data.hydro === true;
  const registration = [
    oneLine(c.form + capital),
    companyTemplate && c.siren && `SIREN ${oneLine(c.siren).replace(/^SIREN\s+/iu, "")}`,
    companyTemplate && c.registry && `RCS ${oneLine(c.registry).replace(/^RCS\s+/iu, "")}`,
  ].filter(Boolean).join(" · ");
  return parseOfferCompany({
    name: oneLine(c.name), logo: await resolveLogo(c.logo), tagline: registration,
    address: address(oneLine(c.address)), registeredOffice: address(oneLine(c.seat)),
    phone: { landline, mobile: mobile.join(" · ") },
    legal: { siret: oneLine(c.siret), vat: oneLine(c.vat) },
  });
}

/** A historical reprint must never borrow the current profile's logo. */
export async function estimatePreviewCompany(input: Scope & { versionId: string; status: string; seal_hash: string | null }) {
  if (input.status === "draft") return loadOfferCompany(input);
  if (!input.seal_hash) return unavailable;
  try {
    return (await loadVerifiedOfferDocument(input)).proof.clientContractSnapshot?.company ?? unavailable;
  } catch {
    // The legacy page reports seal failures separately.
    return unavailable;
  }
}
