import { cleanup,render,screen,waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";

const {
  confirmMock,
  confirmUnifiedImportFlowMock,
  getUnifiedImportFlowTakeoffCarryOverPreviewMock,
  previewUnifiedImportFlowLinesMock,
  mockPush,
  mockRefresh,
  useImportFlowMock,
  useUiModeMock,
} = vi.hoisted(() => ({
  confirmMock: vi.fn(),
  confirmUnifiedImportFlowMock: vi.fn(),
  getUnifiedImportFlowTakeoffCarryOverPreviewMock: vi.fn(),
  previewUnifiedImportFlowLinesMock: vi.fn(),
  mockPush: vi.fn(),
  mockRefresh: vi.fn(),
  useImportFlowMock: vi.fn(),
  useUiModeMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mockPush,
    refresh: mockRefresh,
  }),
}));

vi.mock("next/dynamic", async () => {
  const React = await vi.importActual<typeof import("react")>("react");

  return {
    default: (loader: () => Promise<{ default: React.ComponentType<unknown> }>) =>
      function MockDynamicComponent(props: Record<string, unknown>) {
        const [ResolvedComponent, setResolvedComponent] =
          React.useState<React.ComponentType<Record<string, unknown>> | null>(null);

        React.useEffect(() => {
          let active = true;

          void loader().then((mod) => {
            if (!active) {
              return;
            }

            setResolvedComponent(() => mod.default as React.ComponentType<Record<string, unknown>>);
          });

          return () => {
            active = false;
          };
        }, []);

        return ResolvedComponent ? <ResolvedComponent {...props} /> : null;
      },
  };
});

vi.mock("@/components/feedback/confirm-provider", () => ({
  useConfirm: () => confirmMock,
}));

vi.mock("@/hooks/useImportFlow", () => ({
  useImportFlow: useImportFlowMock,
}));

vi.mock("@/hooks/useUiMode", () => ({
  useUiMode: useUiModeMock,
}));

vi.mock("@/app/dashboard/affaires/_actions/import-flow", () => ({
  confirmUnifiedImportFlow: confirmUnifiedImportFlowMock,
  previewUnifiedImportFlowLines: previewUnifiedImportFlowLinesMock,
  getUnifiedImportFlowTakeoffCarryOverPreview:
    getUnifiedImportFlowTakeoffCarryOverPreviewMock,
}));

vi.mock("@/components/mappings/ColumnMapper", () => ({
  ColumnMapper: () => <div>Column mapper</div>,
}));

vi.mock("@/components/mappings/DataPreview", () => ({
  DataPreview: () => <div>Data preview</div>,
}));

vi.mock("@/components/affaires/PlansStep", () => ({
  PlansStep: ({
    onSkip,
    onContinue,
  }: {
    onSkip: () => void;
    onContinue: () => void;
    showSuccessBanner?: boolean;
  }) => (
    <div>
      <p>Plans step</p>
      <button type="button" onClick={onSkip}>
        Continuer sans plans
      </button>
      <button type="button" onClick={onContinue}>
        Terminer et acceder au dossier
      </button>
    </div>
  ),
}));

import { UnifiedImportFlow } from "@/components/affaires/UnifiedImportFlow";

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json",
    },
  });
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;

  const promise = new Promise<T>((innerResolve, innerReject) => {
    resolve = innerResolve;
    reject = innerReject;
  });

  return { promise, resolve, reject };
}

async function advanceToConfirmation(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /Suivant : Aperçu/i }));
  await user.click(
    await screen.findByRole("button", { name: /Suivant : Confirmation/i })
  );
}

describe("UnifiedImportFlow", () => {
  let currentLastImportId: string | null;
  let pastHeadingsNotice: string | null;
  let structurePreviewResponse: Record<string, unknown>;
  let hoursTarget: string | null;

  beforeEach(() => {
    vi.clearAllMocks();
    getUnifiedImportFlowTakeoffCarryOverPreviewMock.mockResolvedValue({
      sourceVersionId: null,
      sourceVersionNumber: null,
      state: "not_applicable",
      totalJobs: 0,
      acquiredJobs: 0,
      inProgressJobs: 0,
      actionRequiredJobs: 0,
    });
    currentLastImportId = "11111111-1111-4111-8111-111111111111";
    pastHeadingsNotice = null;
    hoursTarget = null;
    structurePreviewResponse = {
      rows_digest: "d".repeat(64),
      rows_mapping_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      candidates: [],
      footer_row_indexes: [],
      summary: {
        total_rows: 10,
        candidate_rows: 0,
        high_confidence_candidates: 0,
        medium_confidence_candidates: 0,
        zero_price_rows: 0,
        not_priced_rows: 0,
        ignored_footer_rows: 0,
        footer_start_row_index: null,
      },
    };
    const imports = [
      {
        id: "11111111-1111-4111-8111-111111111111",
        status: "completed",
        fileName: "dpgf.csv",
        rowsCount: 10,
        createdAt: "2026-03-05T08:00:00.000Z",
        mode: "server",
      },
    ];
    const importFile = vi.fn().mockResolvedValue(true);
    const importReviewedPdfFile = vi.fn().mockResolvedValue(true);
    const reviewTabularPdfFile = vi.fn();
    const refreshImports = vi.fn();

    useUiModeMock.mockReturnValue({
      mode: "expert",
      setMode: vi.fn(),
      isExpert: true,
      isSimplified: false,
    });

    useImportFlowMock.mockImplementation(() => ({
      imports,
      isLoadingImports: false,
      isRefreshing: false,
      isSubmitting: false,
      uploadProgress: null,
      isPolling: false,
      loadError: null,
      submitError: null,
      workerError: null,
      modeMessage: null,
      lastMode: "server",
      lastImportId: currentLastImportId,
      pastHeadingsNotice,
      maxClientParseSizeBytes: 5 * 1024 * 1024,
      importFile,
      importReviewedPdfFile,
      reviewTabularPdfFile,
      refreshImports,
    }));

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input, init) => {
        const body =
          init?.body && typeof init.body === "string"
            ? (JSON.parse(init.body) as { action?: string })
            : null;

        if (body?.action === "structure-preview") {
          return jsonResponse({
            ok: true,
            data: structurePreviewResponse,
          });
        }

        if (body?.action === "preview") {
          return jsonResponse({
            ok: true,
            data: {
              source_columns: ["designation"],
              validation: {
                is_valid: true,
                missing_required_fields: [],
                duplicate_target_assignments: [],
                mapped_sources_count: 1,
                mapped_targets_count: 1,
              },
              rows: [],
              duplicates: {
                total_groups: 0,
                total_rows_impacted: 0,
              },
            },
          });
        }

        return jsonResponse({
          ok: true,
          data: {
            source_columns: ["reference", "designation"],
            sample_values: {
              reference: ["A-001"],
              designation: ["Poste 1"],
            },
            suggestions: {
              reference: "hex_code",
              designation: "designation",
              ...(hoursTarget ? { heures: hoursTarget } : {}),
            },
            confidence_by_source: {
              reference: "high",
              designation: "high",
            },
            template_exact_match: null,
            auto_validation: {
              can_auto_validate: false,
            },
          },
        });
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("holds navigation while a mapping would be lost, then releases it on explicit cancellation", async () => {
    const exit = vi.fn();
    render(<UnifiedImportFlow projectId="22" registerExit={exit} />);
    await screen.findByRole("button", { name: /Suivant : Aperçu/i });
    const navigate = vi.fn();
    confirmMock.mockResolvedValueOnce(false);
    await exit.mock.lastCall?.[0](navigate);
    expect(navigate).not.toHaveBeenCalled();
    confirmMock.mockResolvedValueOnce(true);
    await exit.mock.lastCall?.[0](navigate);
    expect(navigate).toHaveBeenCalledOnce();
  });

  it("keeps the rows to check in sight up to the confirmation", async () => {
    pastHeadingsNotice = "La ligne 3 est à vérifier.";
    const user = userEvent.setup();
    render(<UnifiedImportFlow projectId="22" />);
    await screen.findByRole("button", { name: /Suivant : Aperçu/i });
    expect(screen.getByText(pastHeadingsNotice)).toBeInTheDocument();
    await advanceToConfirmation(user);
    await screen.findByRole("button", { name: /Créer le chiffrage/i });
    expect(screen.getByText(pastHeadingsNotice)).toBeInTheDocument();
  });

  it("opens the new version without asking for an existing plan again", async () => {
    const user = userEvent.setup();
    const redirectTo = "/dashboard/estimates/44444444-4444-4444-8444-444444444444/edit";
    confirmUnifiedImportFlowMock.mockResolvedValue({
      mode: "version_created", versionNumber: 2, versionId: "44", projectId: "22", redirectTo,
      stats: { insertedRows: 5, invalidRows: 0, insertedSections: 0 },
      lineSummary: { positiveQuantities: 5, withoutQuantity: 0, missingPrices: 5 },
    });
    const exit = vi.fn();
    const complete = vi.fn();
    render(<UnifiedImportFlow projectId="22" takeoffEnabled existingPlanCount={1} registerExit={exit} onComplete={complete} />);
    await screen.findByRole("button", { name: /Suivant : Aperçu/i });
    await advanceToConfirmation(user);
    expect(screen.queryByText("Reprise du métré")).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: /Créer le chiffrage/i }));
    expect(await screen.findByText(/5 quantités importées · 5 prix à compléter/)).toBeVisible();
    expect(screen.getByText(/1 plan au dossier/)).toBeVisible();
    expect(screen.queryByText(/quantité nulle/)).toBeNull();
    const navigate = vi.fn();
    await exit.mock.lastCall?.[0](navigate);
    expect(navigate).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "Retour à l’affaire" }));
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({ versionNumber: 2 }));
    await user.click(screen.getByRole("button", { name: "Ouvrir V2" }));
    expect(mockPush).toHaveBeenCalledWith(redirectTo);
    expect(screen.queryByText("Plans step")).toBeNull();
  });

  it("pins confirmation to the previewed carry-over source version", async () => {
    const user = userEvent.setup();

    getUnifiedImportFlowTakeoffCarryOverPreviewMock.mockResolvedValue({
      sourceVersionId: "33333333-3333-4333-8333-333333333333",
      sourceVersionNumber: 4,
      state: "ready",
      totalJobs: 2,
      acquiredJobs: 2,
      inProgressJobs: 0,
      actionRequiredJobs: 0,
    });
    confirmUnifiedImportFlowMock.mockResolvedValue({
      mode: "version_created",
      importId: "11111111-1111-4111-8111-111111111111",
      projectId: "22222222-2222-4222-8222-222222222222",
      mappingId: "33333333-3333-4333-8333-333333333333",
      versionId: "44444444-4444-4444-8444-444444444444",
      redirectTo: "/dashboard/affaires/22222222-2222-4222-8222-222222222222",
      totals: {
        totalHtCents: 10000,
        totalTaxCents: 2000,
        totalTtcCents: 12000,
      },
      stats: {
        totalRows: 1,
        validRows: 1,
        invalidRows: 0,
        insertedRows: 1,
        skippedRows: 0,
      },
    });

    render(
      <UnifiedImportFlow projectId="22222222-2222-4222-8222-222222222222" />
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Suivant : Aperçu/i })
      ).toBeInTheDocument();
    });

    await advanceToConfirmation(user);
    await user.click(
      await screen.findByRole("button", { name: /Créer le chiffrage/i })
    );

    await waitFor(() => {
      expect(confirmUnifiedImportFlowMock).toHaveBeenCalledWith(
        expect.objectContaining({
          previewSourceVersionId: "33333333-3333-4333-8333-333333333333",
        })
      );
    });
  });

  it("shows a refused confirmation's French reason and way forward, and sends the rows it previewed", async () => {
    const user = userEvent.setup();
    const message = "Le mappage a changé dans un autre onglet : rechargez-le et vérifiez-le avant de confirmer.";
    confirmUnifiedImportFlowMock.mockResolvedValue({
      mode: "refused", reason: "mapping_changed", importId: "11111111-1111-4111-8111-111111111111", message,
    });

    render(<UnifiedImportFlow projectId="22222222-2222-4222-8222-222222222222" />);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Suivant : Aperçu/i })).toBeInTheDocument();
    });
    await advanceToConfirmation(user);
    await user.click(await screen.findByRole("button", { name: /Créer le chiffrage/i }));

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(confirmUnifiedImportFlowMock).toHaveBeenCalledWith(expect.objectContaining({ rowsDigest: "d".repeat(64),
      reviewedMappingId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" }));
    expect(screen.queryByText("Devis créé")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Créer le chiffrage/i })).toBeEnabled();
  });

  const masked = () => Object.assign(new Error("Minified React error #441"), { digest: "123" });
  const refusal = "Cet import est déjà lié à une autre affaire.";

  it.each([
    ["the reason of a refusal", () => confirmUnifiedImportFlowMock.mockResolvedValue({ ok: false, message: refusal }), refusal],
    ["its own sentence for a failure", () => confirmUnifiedImportFlowMock.mockRejectedValue(masked()), "Erreur lors de la confirmation."],
  ])("shows %s when the confirmation does not go through", async (_name, answer, text) => {
    const user = userEvent.setup();
    answer();
    render(<UnifiedImportFlow projectId="22222222-2222-4222-8222-222222222222" />);
    await screen.findByRole("button", { name: /Suivant : Aperçu/i });
    await advanceToConfirmation(user);
    await user.click(await screen.findByRole("button", { name: /Créer le chiffrage/i }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByText(/Minified React/)).not.toBeInTheDocument();
    expect(screen.queryByText("Devis créé")).not.toBeInTheDocument();
  });

  it.each([
    ["the reason of a refusal", () => previewUnifiedImportFlowLinesMock.mockResolvedValue({ ok: false, message: refusal }), refusal],
    ["its own sentence for a failure", () => previewUnifiedImportFlowLinesMock.mockRejectedValue(masked()),
      "Impossible de calculer l'aperçu des lignes."],
  ])("shows %s when the lines cannot be previewed", async (_name, answer, text) => {
    const user = userEvent.setup();
    answer();
    hoursTarget = "labor_hours";
    render(<UnifiedImportFlow projectId="22222222-2222-4222-8222-222222222222" />);
    await user.click(await screen.findByRole("button", { name: /Suivant : Aperçu/i }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByText(/Minified React/)).not.toBeInTheDocument();
  });

  it("names the worksheet's row where the member classifies a line", async () => {
    const user = userEvent.setup();
    structurePreviewResponse = {
      ...structurePreviewResponse,
      sheet_first_row: 3,
      candidates: [{ row_index: 2, title: "Bâtiment B", confidence: "high", suggested_kind: "section",
        suggested_level: 1, reasons: [], sheet_name: "DPGF", source_row_number: 3 }],
      summary: { ...(structurePreviewResponse.summary as object), candidate_rows: 1, high_confidence_candidates: 1 },
    };

    render(<UnifiedImportFlow projectId="22222222-2222-4222-8222-222222222222" />);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Suivant : Aperçu/i })).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: /Suivant : Aperçu/i }));
    expect(await screen.findByText("DPGF · Ligne 5 de la feuille (ligne du tableau 3) · détection sémantique"))
      .toBeInTheDocument();
  });

  // Recette : un DPGF à PU de vente imposés annonçait toutes ses lignes « à 0 € » dans la structure et la confirmation.
  it("announces the lines left without an imposed PU « Non chiffrée », not at 0 €, in the structure and the confirmation", async () => {
    const user = userEvent.setup();
    structurePreviewResponse = {
      ...structurePreviewResponse,
      summary: { ...(structurePreviewResponse.summary as object), total_rows: 419, zero_price_rows: 0, not_priced_rows: 223 },
    };

    render(<UnifiedImportFlow projectId="22222222-2222-4222-8222-222222222222" />);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Suivant : Aperçu/i })).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: /Suivant : Aperçu/i }));
    expect(await screen.findByText("223 ligne(s) « Non chiffrée »")).toBeInTheDocument();
    expect(screen.getByText(/Les lignes sans PU de vente imposé seront créées « Non chiffrée », jamais à 0 €\./u)).toBeInTheDocument();
    expect(screen.queryByText(/ligne\(s\) à 0 €/u)).not.toBeInTheDocument();

    await user.click(await screen.findByRole("button", { name: /Suivant : Confirmation/i }));
    expect(await screen.findByText("Lignes « Non chiffrée »")).toBeInTheDocument();
    expect(screen.getByText("223")).toBeInTheDocument();
    expect(screen.queryByText("Lignes à 0 €")).not.toBeInTheDocument();
  });

  it("waits for the carry-over preview before enabling version creation", async () => {
    const user = userEvent.setup();
    const deferredPreview = createDeferred<{
      sourceVersionId: string | null;
      sourceVersionNumber: number | null;
      state: "not_applicable";
      totalJobs: number;
      acquiredJobs: number;
      inProgressJobs: number;
      actionRequiredJobs: number;
    }>();

    getUnifiedImportFlowTakeoffCarryOverPreviewMock.mockReturnValue(
      deferredPreview.promise
    );

    render(
      <UnifiedImportFlow projectId="22222222-2222-4222-8222-222222222222" />
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Suivant : Aperçu/i })
      ).toBeInTheDocument();
    });

    await advanceToConfirmation(user);

    const createButton = await screen.findByRole("button", {
      name: /Vérification des métrés/i,
    });
    expect(createButton).toBeDisabled();

    deferredPreview.resolve({
      sourceVersionId: null,
      sourceVersionNumber: null,
      state: "not_applicable",
      totalJobs: 0,
      acquiredJobs: 0,
      inProgressJobs: 0,
      actionRequiredJobs: 0,
    });

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Créer le chiffrage/i })
      ).toBeEnabled();
    });
  });

  it("ignores stale PDF review failures after switching to a non-PDF file", async () => {
    const user = userEvent.setup();
    currentLastImportId = null;
    const deferredReview = createDeferred<{
      source_file_name: string;
      source_document_id: string | null;
      tables: Array<{
        page: number;
        tableIndex: number;
        title: string | null;
        headers: string[];
        rows: Array<{ rowIndex: number; cells: string[] }>;
      }>;
      review: {
        review_state: "light_validation";
        import_filename: string;
        source_file_name: string;
        source_document_id: string | null;
        summary: {
          total_tables: number;
          approvable_tables: number;
          rejected_tables: number;
          total_rows: number;
          approvable_rows: number;
        };
        suggested_approved_tables: Array<{ sourcePage: number; tableIndex: number }>;
        tables: unknown[];
      };
    }>();

    useImportFlowMock.mockImplementation(() => ({
      imports: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          status: "completed",
          fileName: "dpgf.csv",
          rowsCount: 10,
          createdAt: "2026-03-05T08:00:00.000Z",
          mode: "server",
        },
      ],
      isLoadingImports: false,
      isRefreshing: false,
      isSubmitting: false,
      uploadProgress: null,
      isPolling: false,
      loadError: null,
      submitError: null,
      workerError: null,
      modeMessage: null,
      lastMode: "server",
      lastImportId: currentLastImportId,
      maxClientParseSizeBytes: 5 * 1024 * 1024,
      importFile: vi.fn().mockResolvedValue(true),
      importReviewedPdfFile: vi.fn().mockResolvedValue(true),
      reviewTabularPdfFile: vi.fn().mockReturnValue(deferredReview.promise),
      refreshImports: vi.fn(),
    }));

    const { container } = render(
      <UnifiedImportFlow projectId="22222222-2222-4222-8222-222222222222" />
    );

    await waitFor(() => {
      expect(screen.getByText("Fichier")).toBeInTheDocument();
    });

    const fileInput = container.querySelector("input[type='file']");
    expect(fileInput).not.toBeNull();

    await user.upload(
      fileInput as HTMLInputElement,
      new File(["%PDF-1.7"], "lot-cvc.pdf", {
        type: "application/pdf",
      })
    );

    expect(
      await screen.findByText(/Détection des tableaux puis validation explicite/i)
    ).toBeInTheDocument();

    await user.upload(
      fileInput as HTMLInputElement,
      new File(["a,b\n1,2"], "lot-cvc.csv", {
        type: "text/csv",
      })
    );

    await waitFor(() => {
      expect(screen.getByText("lot-cvc.csv")).toBeInTheDocument();
    });
    expect(
      screen.queryByText(/Détection des tableaux puis validation explicite/i)
    ).not.toBeInTheDocument();

    deferredReview.reject(new Error("Analyse du PDF tabulaire impossible."));

    await waitFor(() => {
      expect(screen.getByText("lot-cvc.csv")).toBeInTheDocument();
    });
    expect(
      screen.queryByText("Analyse du PDF tabulaire impossible.")
    ).not.toBeInTheDocument();
  });
});
