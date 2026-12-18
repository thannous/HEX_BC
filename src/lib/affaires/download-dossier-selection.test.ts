import { strFromU8, unzipSync } from "fflate";
import { afterEach, expect, it, vi } from "vitest";

import { downloadBlob } from "@/lib/browser-download";
import { downloadDossierSelection } from "./download-dossier-selection";

vi.mock("@/lib/browser-download", () => ({ downloadBlob: vi.fn() }));

const pieces = [
  { documentId: "a", fileName: "Plan étage.pdf" },
  { documentId: "b", fileName: "../plan étage.pdf" },
  { documentId: "c", fileName: "Lot.xlsx" },
];
const attachment = (content: string) => new Response(content, {
  headers: { "Content-Disposition": "attachment; filename=original" },
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("downloads one unmodified original from the project", async () => {
  const read = vi.fn().mockResolvedValue(attachment("classeur"));
  vi.stubGlobal("fetch", read);
  await downloadDossierSelection("projet", [pieces[2]], new AbortController().signal, vi.fn());
  expect(read).toHaveBeenCalledExactlyOnceWith("/api/affaires/projet/intake/files/c/preview?download=1", expect.anything());
  const [blob, name] = vi.mocked(downloadBlob).mock.calls[0];
  expect(name).toBe("Lot.xlsx");
  expect(await blob.text()).toBe("classeur");
});

it("archives only the checked files, keeping both originals with conflicting names", async () => {
  const read = vi.fn().mockResolvedValueOnce(attachment("A")).mockResolvedValueOnce(attachment("B"));
  vi.stubGlobal("fetch", read);
  await downloadDossierSelection("projet", pieces.slice(0, 2), new AbortController().signal, vi.fn());
  expect(read).toHaveBeenCalledTimes(2);
  expect(downloadBlob).toHaveBeenCalledOnce();
  const [blob, name] = vi.mocked(downloadBlob).mock.calls[0];
  expect(name).toMatch(/\.zip$/);
  const entries = unzipSync(new Uint8Array(await blob.arrayBuffer()));
  expect(Object.keys(entries)).toEqual(["Plan étage.pdf", "plan étage (2).pdf"]);
  expect(Object.values(entries).map(bytes => strFromU8(bytes))).toEqual(["A", "B"]);
});

it.each([403, 200])("never saves a partial ZIP or an HTML response (status %s)", async status => {
  const read = vi.fn().mockResolvedValueOnce(attachment("A")).mockResolvedValueOnce(new Response("Erreur", { status }));
  vi.stubGlobal("fetch", read);
  await expect(downloadDossierSelection("projet", pieces, new AbortController().signal, vi.fn())).rejects.toThrow();
  expect(read).toHaveBeenCalledTimes(2);
  expect(downloadBlob).not.toHaveBeenCalled();
});

it("stops reading when the selection is closed", async () => {
  const controller = new AbortController();
  const read = vi.fn(() => {
    controller.abort();
    return attachment("A");
  });
  vi.stubGlobal("fetch", read);
  await expect(downloadDossierSelection("projet", pieces, controller.signal, vi.fn())).rejects.toThrow();
  expect(read).toHaveBeenCalledOnce();
  expect(downloadBlob).not.toHaveBeenCalled();
});
