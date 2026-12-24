import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CostingWorkbookKitsReport } from "@/lib/catalogue/costing-workbook-kits-contract";

vi.mock("@/lib/catalogue/costing-workbook-companion-file", () => ({
  readWorkbookCompanionSheets: vi.fn(),
}));

import { readWorkbookCompanionSheets } from "@/lib/catalogue/costing-workbook-companion-file";

import { WorkbookKitsPanel } from "./WorkbookKitsPanel";

/**
 * The kits of the costing workbook as ouvrages, beside its articles:
 *  1. a workbook without « Kits » and « Kits_Lignes » shows nothing more;
 *  2. the comparison writes nothing, lists the components the catalogue lacks and the hours it rounds;
 *  3. a labour type is paid at the role chosen here, and the comparison runs again with that choice;
 *  4. the creation sends the comparison's token, the same choices and the file's name, and says what was created;
 *  5. the comparison says how many lines follow their article's reference price, where the workbook's price differs
 *     and which articles have none;
 *  6. every comparison sends the file's name too: the server's token covers what the creation writes, the file's name
 *     included, so a comparison without it made every creation refused as « changed since the preview ».
 */

const KITS = [["ID_kit", "Désignation"], ["K_TUB_20", "Tuyauterie fictive DN20"]];
const LINES = [["ID_kit", "ID_comp", "Qte"], ["K_TUB_20", "TUB.F.20", 1]];
const MONTEUR = "70000000-0000-4000-8000-000000000001";
const SOUDEUR = "70000000-0000-4000-8000-000000000002";

const REPORT: CostingWorkbookKitsReport = {
  confirmed: false, preview_token: "b".repeat(64), to_create: 1, created: 0, already_in_library: 3, lines: 2, missing_headers: [],
  proposed: [{ row: 2, code: "K_TUB_20", name: "Tuyauterie fictive DN20", renamed: false, lines: 2, unresolved_lines: 1 }],
  not_imported: [{ sheet: "Kits", row: 3, kit_code: "K_VIDE", reason: "kit_without_lines", value: null }],
  unresolved_components: [{ code: "COL.F.20", lines: 1, ambiguous: false }],
  labor_types: [{ code: "MON", lines: 2, labor_role_id: MONTEUR, matched_by: "name" }],
  labor_roles: [{ id: MONTEUR, name: "Monteur" }, { id: SOUDEUR, name: "Soudeur" }],
  supply_types_unmatched: [],
  // Rounded for its quantity (kept with its hours per unit: not listed), and zero for a zero quantity (listed).
  hours_inexact: [
    { kit_code: "K_TUB_20", row: 4, title: "Coude fictif", quantity: 1.1, hours_per_unit: 0.495, h_mo: 0.545 },
    { kit_code: "K_TUB_20", row: 5, title: "Té fictif", quantity: 0, hours_per_unit: 0.25, h_mo: 0 },
  ],
  rounded_prices: 0,
  lines_without_price: 0,
  linked_lines: 1,
  linked_price_differs: 1,
  linked_without_reference_price: { articles: 1, lines: 1 },
};

const file = new File(["fictif"], "bible-fictive.xlsm");
const requests: Array<Record<string, unknown>> = [];

beforeEach(() => {
  requests.length = 0;
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (_input, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    requests.push(body);
    const answer = body.confirm ? { ...REPORT, confirmed: true, preview_token: null, created: 1 } : REPORT;
    return Response.json({ ok: true, data: answer });
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.mocked(readWorkbookCompanionSheets).mockReset();
});

/** Creates what the latest comparison proposes: the button is disabled until that comparison is answered. */
async function createOuvrage(user: ReturnType<typeof userEvent.setup>) {
  const create = await screen.findByRole("button", { name: "Créer 1 ouvrage" });
  await waitFor(() => expect(create).toBeEnabled());
  await user.click(create);
}

describe("WorkbookKitsPanel", () => {
  it("shows nothing for a workbook without kits (1)", async () => {
    vi.mocked(readWorkbookCompanionSheets).mockResolvedValue({ sheets: new Map([["Kits", KITS]]), date1904: false });
    const { container } = render(<WorkbookKitsPanel file={file} fileName="bible-fictive.xlsm" />);
    await waitFor(() => expect(readWorkbookCompanionSheets).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("sends the file's name with every comparison, as the creation does (6)", async () => {
    vi.mocked(readWorkbookCompanionSheets).mockResolvedValue({ sheets: new Map([["Kits", KITS], ["Kits_Lignes", LINES]]), date1904: false });
    const user = userEvent.setup({ delay: null });
    render(<WorkbookKitsPanel file={file} fileName="bible-fictive.xlsm" />);

    await user.click(await screen.findByRole("button", { name: "Comparer les kits à la bibliothèque" }));
    await screen.findByText("1 ouvrage à créer, 2 lignes");
    await user.selectOptions(screen.getByRole("combobox", { name: "Rôle de main-d’œuvre pour MON" }), SOUDEUR);
    await waitFor(() => expect(requests).toHaveLength(2));
    await createOuvrage(user);
    await screen.findByText("1 ouvrage créé dans la bibliothèque, en brouillon : validez-le avant de le placer dans un devis.");

    expect(requests.map((request) => request.source_name)).toEqual(["bible-fictive.xlsm", "bible-fictive.xlsm", "bible-fictive.xlsm"]);
  });

  it("compares, takes a chosen labour role, then creates the ouvrages the comparison proposed (2, 3, 4, 5)", async () => {
    vi.mocked(readWorkbookCompanionSheets).mockResolvedValue({ sheets: new Map([["Kits", KITS], ["Kits_Lignes", LINES]]), date1904: false });
    const user = userEvent.setup({ delay: null });
    render(<WorkbookKitsPanel file={file} fileName="bible-fictive.xlsm" />);

    await user.click(await screen.findByRole("button", { name: "Comparer les kits à la bibliothèque" }));

    expect(await screen.findByText("1 ouvrage à créer, 2 lignes")).toBeInTheDocument();
    expect(requests[0]).toMatchObject({ kits: KITS, kit_lines: LINES, confirm: false, labor_roles: [] });
    await user.click(screen.getByRole("button", { name: "Détail de la comparaison" }));
    expect(screen.getByText("3 déjà dans la bibliothèque (même code de kit), laissés tels quels")).toBeVisible();
    expect(screen.getByText(/1 composant absent du catalogue/)).toBeInTheDocument();
    expect(screen.getByText("1 ligne à quantité nulle (0 h au total, heures par unité conservées)")).toBeInTheDocument();
    expect(screen.queryByText(/Coude fictif/)).toBeNull();
    expect(screen.getByText("Kit sans ligne · 1")).toBeInTheDocument();
    expect(screen.getByText("1 ligne au prix de référence de son article")).toBeInTheDocument();
    expect(screen.getByText("1 ligne à un autre prix dans le classeur")).toBeInTheDocument();
    expect(screen.getByText("1 article sans prix de référence : 1 ligne à 0 € jusqu’à sa validation")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Rôle de main-d’œuvre pour MON" })).toHaveValue(MONTEUR);

    await user.selectOptions(screen.getByRole("combobox", { name: "Rôle de main-d’œuvre pour MON" }), SOUDEUR);
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]).toMatchObject({ confirm: false, labor_roles: [{ labor_type: "MON", labor_role_id: SOUDEUR }] });

    await createOuvrage(user);

    expect(await screen.findByText("1 ouvrage créé dans la bibliothèque, en brouillon : validez-le avant de le placer dans un devis.")).toBeInTheDocument();
    expect(requests.at(-1)).toMatchObject({
      confirm: true, preview_token: "b".repeat(64), source_name: "bible-fictive.xlsm", labor_roles: [{ labor_type: "MON", labor_role_id: SOUDEUR }],
    });
  });
});
