import type { QuoteFile } from "@/lib/estimates/consultation/drafts";

const bucket = "supplier-consultation-quotes";
async function quoteStorage() {
  const { createSupabaseBrowserClient } = await import("@/lib/supabase/client");
  return createSupabaseBrowserClient().storage.from(bucket);
}
const mime = {
  pdf: "application/pdf",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

function path(scope: string, file: QuoteFile) {
  if (!/^[\da-f-]{36}\/[\da-f-]{36}\/[\da-f-]{36}$/i.test(scope) ||
      !/^[a-f0-9]{64}$/.test(file.hash) || !["pdf", "xlsx"].includes(file.format) ||
      !file.name.toLowerCase().endsWith("." + file.format) || /[\\/\u202a-\u202e\u2066-\u2069]/u.test(file.name))
    throw new Error("Identifiant du devis invalide.");
  return scope + "/" + file.hash + "." + file.format;
}

async function sha256(bytes: ArrayBuffer) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, "0")).join("");
}

/** The SHA-256 of these bytes, in lowercase hexadecimal: the identity of a quote file. */
export async function digest(blob: Blob) {
  return sha256(await blob.arrayBuffer());
}

export async function describeQuote(file: File): Promise<QuoteFile> {
  const format = /\.xlsx$/i.test(file.name) ? "xlsx" : /\.pdf$/i.test(file.name) ? "pdf" : null;
  if (!format || !file.size || file.size > (format === "pdf" ? 10 : 5) * 1024 ** 2)
    throw new Error("Choisissez un PDF de 10 Mio maximum ou un fichier Excel .xlsx de 5 Mio maximum.");
  const signature = new Uint8Array(await file.slice(0, 5).arrayBuffer());
  const expected = format === "pdf" ? [37, 80, 68, 70, 45] : [80, 75, 3, 4];
  if (!expected.every((byte, i) => signature[i] === byte))
    throw new Error("Le contenu du fichier ne correspond pas à son extension.");
  // A workbook is read whole once, for its directory and its hash.
  let bytes: ArrayBuffer | undefined;
  if (format === "xlsx") {
    // Inspect the directory without expanding any entries or evaluating formulas.
    const { unzipSync } = await import("fflate");
    const names = new Set<string>();
    try {
      bytes = await file.arrayBuffer();
      unzipSync(new Uint8Array(bytes), { filter(entry) {
        names.add(entry.name);
        return false;
      } });
    } catch { throw new Error("Classeur Excel illisible."); }
    if (!names.has("xl/workbook.xml") || !names.has("[Content_Types].xml") || names.has("xl/vbaProject.bin"))
      throw new Error("Choisissez un classeur Excel .xlsx sans macros.");
  }
  const name = file.name.replace(/[\\/\u202a-\u202e\u2066-\u2069]/gu, "_").slice(-255);
  return { hash: bytes ? await sha256(bytes) : await digest(file), name, format };
}

export async function readQuote(scope: string, quote: QuoteFile) {
  const key = path(scope, quote);
  const { data, error } = await (await quoteStorage()).download(key);
  if (error || !data || await digest(data) !== quote.hash)
    throw new Error("Impossible de récupérer l’original. Vérifiez votre accès et réessayez.");
  return data.slice(0, data.size, mime[quote.format]);
}

export async function storeQuote(scope: string, quote: QuoteFile, file: File) {
  const key = path(scope, quote);
  const { error } = await (await quoteStorage())
    .upload(key, file.slice(0, file.size, mime[quote.format]), { cacheControl: "0", upsert: false });
  if (!error) return;
  // A retry or another revision may already have stored these bytes. Never replace them.
  try { await readQuote(scope, quote); }
  catch { throw new Error("Devis non enregistré. Vérifiez votre connexion et réessayez."); }
}
