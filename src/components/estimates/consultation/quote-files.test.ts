// @vitest-environment node
import { expect, it, vi } from "vitest";
import { zipSync } from "fflate";
import { describeQuote, readQuote, storeQuote } from "./quote-files";

const storage = vi.hoisted(() => ({ download: vi.fn(), upload: vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({
  createSupabaseBrowserClient: () => ({ storage: { from: () => storage } }),
}));
const scope = [1, 2, 3].map(n => "11111111-1111-4111-8111-11111111111" + n).join("/");

it("rattache le PDF par empreinte et vérifie les octets en cas de nouvel essai", async () => {
  const file = new File(["%PDF-1.5 exemple"], "Exemple.pdf");
  const quote = await describeQuote(file);
  storage.upload.mockResolvedValue({ error: new Error("duplicate") });
  storage.download.mockResolvedValue({ data: file });
  await storeQuote(scope, quote, file);
  const key = scope + "/" + quote.hash + ".pdf";
  expect(storage.upload).toHaveBeenCalledWith(key, expect.objectContaining({ type: "application/pdf" }),
    { cacheControl: "0", upsert: false });
  expect(storage.download).toHaveBeenCalledWith(key);
  storage.download.mockResolvedValue({ data: new Blob(["autre"]) });
  await expect(storeQuote(scope, quote, file)).rejects.toThrow("non enregistré");
  await expect(readQuote(scope, quote)).rejects.toThrow("original");
  await expect(readQuote(scope, { ...quote, name: "test.exe" })).rejects.toThrow("invalide");
  await expect(readQuote("../", quote)).rejects.toThrow("invalide");
});

it("refuse les fichiers trop gros, les extensions trompeuses et les classeurs à macros", async () => {
  await expect(describeQuote(new File(["texte"], "test.pdf"))).rejects.toThrow("extension");
  await expect(describeQuote(new File([new Uint8Array(5 * 1024 ** 2 + 1)], "test.xlsx"))).rejects.toThrow("5 Mo au plus");
  const excel = (names: string[]) => new File([Uint8Array.from(zipSync(
    Object.fromEntries(names.map(name => [name, new Uint8Array([1])]))))], "test.xlsx");
  const files = ["[Content_Types].xml", "xl/workbook.xml"];
  await expect(describeQuote(excel(["texte"]))).rejects.toThrow("classeur");
  await expect(describeQuote(excel([...files, "xl/vbaProject.bin"]))).rejects.toThrow("macros");
  const file = excel(files);
  const quote = await describeQuote(file);
  storage.upload.mockResolvedValue({ error: null });
  await storeQuote(scope, quote, file);
  expect(storage.upload).toHaveBeenCalledWith(scope + "/" + quote.hash + ".xlsx",
    expect.objectContaining({ type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
    { cacheControl: "0", upsert: false });
});
