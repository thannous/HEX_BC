import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Failure modes: the browser deletes the draft orders of a chantier itself; the question or the message says something
 * else than what the server does; an archived chantier looks like the others, cannot be restored, or comes back by
 * being corrected; a member who may not write a chantier is offered the buttons; a code projet already taken is
 * reported in the database's English, or without saying that an archived chantier holds it.
 */

type Site = { id: string; name: string; project_code: string; is_active: boolean };

const { confirm, database, context } = vi.hoisted(() => ({
  confirm: vi.fn(),
  database: { sites: [] as Site[], linkedOrders: 0, updates: [] as unknown[], updatedRows: 1, codeTaken: false },
  context: { role: "admin" },
}));
vi.mock("@/components/feedback/confirm-provider", () => ({ useConfirm: () => confirm }));
vi.mock("@/lib/auth/user-context", () => ({
  useUserContext: () => ({ tenantId: "tenant", profile: { tenant_role: context.role } }),
  useOptionalUserContext: () => null,
}));
vi.mock("@/lib/supabase/client", () => ({
  createSupabaseBrowserClient: () => ({
    // No delete: the browser has none to make.
    from: (table: string) => table === "purchase_orders"
      ? { select: () => ({ eq: async () => ({ count: database.linkedOrders, error: null }) }) }
      : {
        select: () => ({ eq: () => ({ order: async () => ({ data: database.sites, error: null }) }) }),
        update: (values: unknown) => ({ eq: () => ({ select: async () => {
          database.updates.push(values);
          if (database.codeTaken) return { data: null, error: CODE_TAKEN };
          return { data: Array.from({ length: database.updatedRows }, () => ({ id: "x" })), error: null };
        } }) }),
        insert: () => ({ select: async () => ({ data: null, error: CODE_TAKEN }) }),
      },
  }),
}));

/** The database's answer to a code already taken in the company. */
const CODE_TAKEN = {
  code: "23505",
  message: 'duplicate key value violates unique constraint "delivery_sites_tenant_project_code_key"',
};

import SitesPage from "@/app/dashboard/sites/page";

const ACTIVE: Site = { id: "a1", name: "Résidence des Tilleuls", project_code: "RT-01", is_active: true };
const ARCHIVED: Site = { id: "a2", name: "École des Lilas", project_code: "EL-02", is_active: false };

/** The server: it answers `mode`, and the directory read afterwards shows it. */
function serve(mode: "deleted" | "archived" | "restored" | "refused") {
  const sent: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== "/api/delivery-sites" || init?.method !== "POST") throw new Error(`Appel inattendu : ${String(input)}`);
    const body = JSON.parse(String(init.body)) as { id: string };
    sent.push(body);
    if (mode === "refused") {
      return { ok: false, status: 404, json: async () => ({ ok: false, error: { message: "Chantier introuvable." } }) };
    }
    database.sites = mode === "deleted"
      ? database.sites.filter((site) => site.id !== body.id)
      : database.sites.map((site) => site.id === body.id ? { ...site, is_active: mode === "restored" } : site);
    return { ok: true, status: 200, json: async () => ({ ok: true, data: { id: body.id, mode } }) };
  }));
  return sent;
}

async function openPage() {
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <SitesPage />
    </SWRConfig>,
  );
  await screen.findAllByText(ACTIVE.name);
  return userEvent.setup();
}

const press = async (user: ReturnType<typeof userEvent.setup>, name: string) =>
  user.click((await screen.findAllByRole("button", { name }))[0]!);

/** What a chantier's row menu offers, the menu left open. */
async function rowActions(user: ReturnType<typeof userEvent.setup>, site: string) {
  await press(user, `Actions pour ${site}`);
  return within(await screen.findByRole("menu"));
}

const choose = async (user: ReturnType<typeof userEvent.setup>, action: string, site: string) =>
  user.click((await rowActions(user, site)).getByRole("menuitem", { name: action }));

describe("chantier deletion", () => {
  beforeEach(() => {
    confirm.mockReset().mockResolvedValue(true);
    Object.assign(database, { sites: [ACTIVE, ARCHIVED], linkedOrders: 0, updates: [], updatedRows: 1, codeTaken: false });
    context.role = "admin";
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("asks to archive a chantier with orders, says they are kept, and moves it to the archived ones", async () => {
    database.linkedOrders = 3;
    const sent = serve("archived");
    const user = await openPage();
    await choose(user, "Supprimer", ACTIVE.name);

    expect(await screen.findByText(`Chantier « ${ACTIVE.name} » archivé. Ses bons de commande sont conservés.`)).toBeInTheDocument();
    expect(confirm).toHaveBeenCalledWith({
      title: `Archiver le chantier « ${ACTIVE.name} » ?`,
      description: "3 bons de commande y sont liés : ils sont conservés, brouillons compris. Le chantier ne sera plus proposé dans les nouveaux bons. Vous pourrez le restaurer.",
      confirmLabel: "Archiver",
    });
    // The question said « Vous pourrez le restaurer »: nothing sent may delete.
    expect(sent).toEqual([{ action: "archive", id: ACTIVE.id }]);
    await waitFor(() => expect(screen.queryByText(ACTIVE.name)).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Archivés 2" })).toBeInTheDocument();
  });

  it("says it deleted an unused chantier, and says why it archived one it found used", async () => {
    const sent = serve("deleted");
    let user = await openPage();
    await choose(user, "Supprimer", ACTIVE.name);
    expect(await screen.findByText(`Chantier « ${ACTIVE.name} » supprimé.`)).toBeInTheDocument();
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
      title: `Supprimer le chantier « ${ACTIVE.name} » ?`,
      description: "Aucun bon de commande trouvé pour ce chantier. Il sera supprimé définitivement, ou archivé s’il est encore utilisé.",
    }));
    expect(sent).toEqual([{ action: "delete", id: ACTIVE.id }]);

    cleanup();
    database.sites = [ACTIVE];
    serve("archived");
    user = await openPage();
    await choose(user, "Supprimer", ACTIVE.name);
    expect(await screen.findByText(
      `Chantier « ${ACTIVE.name} » archivé, et non supprimé : un bon de commande l’utilise encore.`,
    )).toBeInTheDocument();
  });

  it("shows the server's refusal, and sends nothing when the question is declined", async () => {
    const sent = serve("refused");
    const user = await openPage();
    await choose(user, "Supprimer", ACTIVE.name);
    expect(await screen.findByText("Chantier introuvable.")).toBeInTheDocument();
    expect(screen.queryByText(/ (supprimé|archivé)\./)).not.toBeInTheDocument();

    confirm.mockResolvedValue(false);
    await choose(user, "Supprimer", ACTIVE.name);
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
    await confirm.mock.results[1]!.value;
    expect(sent).toHaveLength(1);
  });

  it("keeps archived chantiers apart, marked, and restores one", async () => {
    const sent = serve("restored");
    const user = await openPage();
    expect(screen.queryByText(ARCHIVED.name)).not.toBeInTheDocument();

    await press(user, "Archivés 1");
    expect((await screen.findAllByText(ARCHIVED.name)).length).toBeGreaterThan(0);
    // Said once for the list, which shows only them.
    expect(screen.getByText("1 chantier archivé")).toBeInTheDocument();
    expect(screen.queryByText(ACTIVE.name)).not.toBeInTheDocument();
    const menu = await rowActions(user, ARCHIVED.name);
    expect(menu.queryByRole("menuitem", { name: "Supprimer" })).not.toBeInTheDocument();

    await user.click(menu.getByRole("menuitem", { name: "Restaurer" }));
    expect(await screen.findByText(`Chantier « ${ARCHIVED.name} » restauré.`)).toBeInTheDocument();
    expect(sent).toEqual([{ action: "restore", id: ARCHIVED.id }]);
    // None left archived: the directory comes back, with the restored one.
    expect((await screen.findAllByText(ACTIVE.name)).length).toBeGreaterThan(0);
    expect((await rowActions(user, ARCHIVED.name)).getByRole("menuitem", { name: "Supprimer" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Archivés/ })).not.toBeInTheDocument();
  });

  it("corrects an archived chantier without restoring it, and does not call a write that reached nothing a success", async () => {
    const user = await openPage();
    await press(user, "Archivés 1");
    await press(user, `Modifier ${ARCHIVED.name}`);
    await user.type(await screen.findByLabelText("Ville"), "Grenoble");
    database.updatedRows = 0;
    await user.click(screen.getByRole("button", { name: "Mettre à jour" }));

    expect(await screen.findByText("Rien n’a été enregistré : ce chantier n’existe plus ou vous ne pouvez pas le modifier.")).toBeInTheDocument();
    expect(database.updates).toEqual([expect.objectContaining({ city: "Grenoble" })]);
    expect(database.updates[0]).not.toHaveProperty("is_active");
  });

  it.each([
    [ACTIVE, "Le code projet « RT-01 » est déjà utilisé par le chantier « Résidence des Tilleuls »."],
    [ARCHIVED, "Le code projet « EL-02 » est celui du chantier archivé « École des Lilas ». Restaurez ce chantier ou choisissez un autre code."],
  ])("names the chantier that holds the code projet ($name)", async (holder, message) => {
    const user = await openPage();
    await press(user, "Ajouter un chantier");
    await user.type(await screen.findByLabelText("Nom du chantier *"), "Nouveau chantier");
    await user.type(screen.getByLabelText("Code projet"), ` ${holder.project_code} `);
    await user.click(screen.getByRole("button", { name: "Ajouter" }));

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByText(/duplicate key/)).not.toBeInTheDocument();
  });

  it("says so too when a chantier is corrected with a code already taken", async () => {
    database.codeTaken = true;
    const user = await openPage();
    await press(user, `Modifier ${ACTIVE.name}`);
    const code = await screen.findByLabelText("Code projet");
    await user.clear(code);
    await user.type(code, ARCHIVED.project_code);
    await user.click(screen.getByRole("button", { name: "Mettre à jour" }));

    expect(await screen.findByText(/est celui du chantier archivé « École des Lilas »/)).toBeInTheDocument();
  });

  it.each(["engineer", "director", "viewer"])("offers no write to a member who is %s", async (role) => {
    context.role = role;
    const user = await openPage();
    await press(user, "Archivés 1");
    await screen.findAllByText(ARCHIVED.name);

    expect(screen.queryByRole("button", { name: /^(Ajouter|Modifier|Supprimer|Restaurer|Actions pour)/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Actualiser les chantiers" })).toBeEnabled();
  });
});
