import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const parseFileMock = vi.hoisted(() => vi.fn());

vi.mock("@/hooks/useFileParser", () => ({
  useFileParser: () => ({
    parseFile: parseFileMock,
  }),
}));

import { useImportFlow } from "@/hooks/useImportFlow";
import { EMPTY_IMPORT_MESSAGE } from "@/lib/imports/empty-import";
import { OpenQuoteError } from "@/lib/text/delimited";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json",
    },
  });
}

describe("useImportFlow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    parseFileMock.mockResolvedValue({
      mode: "worker",
      parser: "csv",
      rows: [{ designation: "Tube DN15" }],
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps a successful import when imports refresh fails", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ ok: true, data: [] }))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            ok: true,
            data: {
              id: "import-created",
            },
          },
          201
        )
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            ok: false,
            error: {
              message: "Service temporairement indisponible",
            },
          },
          503
        )
      );

    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() => useImportFlow());

    await waitFor(() => {
      expect(result.current.isLoadingImports).toBe(false);
    });

    const file = new File(["a,b\n1,2"], "sample.csv", { type: "text/csv" });

    let success = false;
    await act(async () => {
      success = await result.current.importFile(file);
    });

    expect(success).toBe(true);
    expect(result.current.submitError).toBeNull();
    expect(result.current.lastImportId).toBe("import-created");
    expect(result.current.modeMessage).toContain("navigateur");
    // A server failure says nothing about this request: the hook keeps its own message.
    expect(result.current.loadError).toContain("HTTP 503");
  });

  // N13: an empty workbook was imported with no line, the step was checked and the mapping showed no column. The
  // browser's reading is not trusted to refuse: its CSV parser misses some files the server reads.
  it("hands a file the browser read without lines to the server, and shows the server's reason", async () => {
    parseFileMock.mockResolvedValue({ mode: "worker", parser: "xlsx", rows: [] });
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ ok: true, data: [] }))
      .mockResolvedValueOnce(jsonResponse({ ok: false, error: { code: "BAD_REQUEST", message: EMPTY_IMPORT_MESSAGE } }, 400));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("XMLHttpRequest", undefined);

    const { result } = renderHook(() => useImportFlow());
    await waitFor(() => {
      expect(result.current.isLoadingImports).toBe(false);
    });

    let success = true;
    await act(async () => {
      success = await result.current.importFile(new File(["PK"], "vide.xlsx"));
    });

    expect(success).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((fetchMock.mock.calls[1]?.[1] as RequestInit).body).toBeInstanceOf(FormData);
    expect(result.current.submitError).toBe(EMPTY_IMPORT_MESSAGE);
    expect(result.current.workerError).toBeNull();
    expect(result.current.lastImportId).toBeNull();
  });

  // The server's reader would take every row after the quote for one cell, and import the rest without a word.
  it("refuses a CSV whose quote is never closed without handing it to the server", async () => {
    parseFileMock.mockRejectedValue(new OpenQuoteError(3));
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ ok: true, data: [] }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("XMLHttpRequest", undefined);
    const { result } = renderHook(() => useImportFlow());
    await waitFor(() => expect(result.current.isLoadingImports).toBe(false));

    let success = true;
    await act(async () => { success = await result.current.importFile(new File(["x"], "ouvert.csv")); });

    expect(success).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.submitError)
      .toBe("Le fichier CSV contient un guillemet non refermé (à partir de la ligne 3) : corrigez-le puis réessayez.");
    expect(result.current.workerError).toBeNull();
  });

  it("imports a CSV with shifted rows, and names them until the next file", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => jsonResponse({ ok: true, data: { id: "import-created" } })));
    const { result } = renderHook(() => useImportFlow());
    await waitFor(() => expect(result.current.isLoadingImports).toBe(false));
    const importWith = async (shiftedLines: number[]) => {
      parseFileMock.mockResolvedValue({ mode: "worker", parser: "csv", rows: [{ a: "1" }], rowLineNumbers: [2],
        pastHeadings: { lines: [2, 3, ...shiftedLines], shiftedLines, firstColumn: 5 } });
      await act(async () => { await result.current.importFile(new File(["x"], "dpgf.csv")); });
      expect(result.current.lastImportId).toBe("import-created");
      return result.current.pastHeadingsNotice;
    };

    expect(await importWith([3])).toBe("La ligne 3 du fichier continue après la dernière colonne titrée : vérifiez ses guillemets et ses séparateurs, sa quantité et son prix peuvent être décalés.");
    expect(await importWith([3, 5, 6, 7, 8, 9, 12])).toBe("Les lignes 3, 5, 6, 7, 8 et 2 autres du fichier continuent après la dernière colonne titrée : vérifiez leurs guillemets et leurs séparateurs, leurs quantités et leurs prix peuvent être décalés.");
    expect(await importWith([])).toBeNull();
  });

  it("shows once a reason the browser and the server both give", async () => {
    const reason = "La ligne d'en-tête 50 est hors limites pour ce fichier.";
    parseFileMock.mockRejectedValue(new Error(reason));
    vi.stubGlobal("fetch", vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ ok: true, data: [] }))
      .mockResolvedValueOnce(jsonResponse({ ok: false, error: { code: "BAD_REQUEST", message: reason } }, 400)));
    vi.stubGlobal("XMLHttpRequest", undefined);

    const { result } = renderHook(() => useImportFlow());
    await waitFor(() => {
      expect(result.current.isLoadingImports).toBe(false);
    });
    await act(async () => {
      await result.current.importFile(new File(["Désignation;Unité\n"], "court.csv"), { headerRowNumber: 50 });
    });

    expect(result.current.submitError).toBe(reason);
    expect(result.current.workerError).toBeNull();
  });

  // Browsers send the server fallback through XMLHttpRequest, for its upload progress.
  it.each([
    [400, { ok: false, error: { code: "BAD_REQUEST", message: EMPTY_IMPORT_MESSAGE } }, EMPTY_IMPORT_MESSAGE],
    [401, { ok: false, error: { code: "UNAUTHORIZED", message: "Unauthorized" } }, "Création de l'import impossible. (HTTP 401)"],
    [500, { ok: false, error: { code: "INTERNAL_ERROR", message: "Une erreur interne est survenue." } }, "Création de l'import impossible. (HTTP 500)"],
  ])("shows what the upload answer says about the file (HTTP %i)", async (status, body, shown) => {
    parseFileMock.mockResolvedValue({ mode: "worker", parser: "csv", rows: [] });
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ ok: true, data: [] })));
    class AnsweringXhr {
      status = 0;
      responseText = "";
      upload = { addEventListener: vi.fn() };
      private listeners = new Map<string, () => void>();
      open = vi.fn();
      addEventListener(type: string, listener: () => void) {
        this.listeners.set(type, listener);
      }
      send() {
        this.status = status;
        this.responseText = JSON.stringify(body);
        queueMicrotask(() => this.listeners.get("load")?.());
      }
    }
    vi.stubGlobal("XMLHttpRequest", AnsweringXhr);

    const { result } = renderHook(() => useImportFlow());
    await waitFor(() => {
      expect(result.current.isLoadingImports).toBe(false);
    });
    await act(async () => {
      await result.current.importFile(new File(["Désignation;Unité\r"], "vide.csv"));
    });

    expect(result.current.submitError).toBe(shown);
    expect(result.current.lastImportId).toBeNull();
  });

  it("passes projectId in multipart fallback payload", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ ok: true, data: [] }))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            ok: true,
            data: {
              id: "import-fallback-project",
            },
          },
          201
        )
      )
      .mockResolvedValueOnce(jsonResponse({ ok: true, data: [] }));

    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("XMLHttpRequest", undefined);

    const projectId = "44444444-4444-4444-8444-444444444444";
    const { result } = renderHook(() => useImportFlow({ projectId }));

    await waitFor(() => {
      expect(result.current.isLoadingImports).toBe(false);
    });

    const oversizedFile = new File(
      [new Uint8Array((5 * 1024 * 1024) + 1)],
      "large.csv",
      { type: "text/csv" }
    );

    await act(async () => {
      await result.current.importFile(oversizedFile);
    });

    expect(parseFileMock).not.toHaveBeenCalled();

    const createCall = fetchMock.mock.calls[1];
    expect(createCall?.[0]).toBe("/api/imports");
    const createInit = createCall?.[1] as RequestInit;
    expect(createInit.method).toBe("POST");
    expect(createInit.body).toBeInstanceOf(FormData);
    const formData = createInit.body as FormData;
    expect(formData.get("projectId")).toBe(projectId);
  });
});
