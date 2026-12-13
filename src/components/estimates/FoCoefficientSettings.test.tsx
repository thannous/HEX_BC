import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { UserProvider, type UserProfile } from "@/lib/auth/user-context";
import { FoCoefficientSettings } from "./FoCoefficientSettings";

const actions = vi.hoisted(() => ({ readFoCoefficientSettings: vi.fn(), saveFoCoefficientSettings: vi.fn() }));
vi.mock("@/app/dashboard/_actions/fo-coefficients", () => actions);

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const account = { userId: "member", tenantId: "company", isAdmin: false };
const field = "Ma préférence — Raccord";
function response(personal: number | null, owner = account) {
  return {
    owner: { userId: owner.userId, tenantId: owner.tenantId },
    canManageCompany: owner.isAdmin,
    rows: [{ id: "supply", name: "Raccord", company: 1.02, transport: null, personal }],
  };
}

function table(initial: ReturnType<typeof response> | null, owner: typeof account | null = account) {
  const profile: UserProfile | null = owner && {
    id: owner.userId, full_name: "Membre", phone: null, job_title: null, work_email: null, role: "buyer",
    tenant_id: owner.tenantId, tenant_role: owner.isAdmin ? "admin" : "engineer", ui_mode: "expert",
  };
  return (
    <UserProvider initialUserEmail={`${owner?.userId ?? "test"}@example.test`} initialProfile={profile}>
      <FoCoefficientSettings owner={owner} initial={initial} />
    </UserProvider>
  );
}

it("shows only the actual personal settings without a second read, and allows an empty list", () => {
  const view = render(table(response(1.25)));
  expect(screen.getByRole("textbox", { name: field })).toHaveValue("1,25");
  expect(screen.getAllByRole("textbox")).toHaveLength(1);
  view.unmount();
  render(table({ ...response(null), rows: [] }));
  expect(screen.getByText("Aucune famille de fourniture.")).toBeVisible();
  expect(actions.readFoCoefficientSettings).not.toHaveBeenCalled();
});

it("recovers a failed server read and a failed retry when a refresh succeeds", async () => {
  actions.readFoCoefficientSettings.mockRejectedValue(new Error("lecture"));
  const view = render(table(null));
  expect(await screen.findByText("Impossible de charger les coefficients fourniture.")).toBeVisible();
  expect(screen.queryByRole("textbox")).toBeNull();
  view.rerender(table(response(1.03)));
  expect(await screen.findByRole("textbox", { name: field })).toHaveValue("1,03");
  expect(screen.queryByText("Impossible de charger les coefficients fourniture.")).toBeNull();
  expect(actions.readFoCoefficientSettings).toHaveBeenCalledExactlyOnceWith(account);
});

it.each([
  { ...account, userId: "another" },
  { ...account, tenantId: "another" },
  { ...account, isAdmin: true },
  null,
])("never uncovers a draft on a different profile or after its read fails (%j)", async (other) => {
  const user = userEvent.setup();
  const view = render(table(response(null)));
  await user.type(screen.getByRole("textbox", { name: field }), "1,23");
  view.rerender(table(other && response(1.01, other), other));
  expect(screen.getByRole("alert")).toHaveTextContent("Rechargez la page.");
  view.rerender(table(null, other));
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("button", { name: "Enregistrer" })).toBeNull();
  view.rerender(table(response(1.08)));
  expect(screen.getByRole("textbox", { name: field })).toHaveValue("1,23");
  expect(actions.saveFoCoefficientSettings).not.toHaveBeenCalled();
});

it("rereads a history payload received during a refresh before it can replace a later save", async () => {
  const user = userEvent.setup();
  const second = response(1.04);
  const view = render(table(response(null)));
  await user.type(screen.getByRole("textbox", { name: field }), "1,25");
  view.rerender(table(second));
  actions.saveFoCoefficientSettings.mockResolvedValue(response(1.25));
  await user.click(screen.getByRole("button", { name: "Enregistrer" }));
  expect(await screen.findByText(/Coefficient enregistré/)).toBeVisible();
  expect(actions.saveFoCoefficientSettings).toHaveBeenCalledExactlyOnceWith([
    { scope: "personal", supplyTypeId: "supply", coefficient: 1.25 },
  ], second.owner);
  view.unmount();
  actions.readFoCoefficientSettings.mockResolvedValue(response(1.25));
  render(table(second));
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(await screen.findByRole("textbox", { name: field })).toHaveValue("1,25");
  expect(actions.readFoCoefficientSettings).toHaveBeenCalledExactlyOnceWith(account);
});

it("keeps a failed change and limits the recovery read to the same owner", async () => {
  const user = userEvent.setup();
  const initial = response(null);
  actions.saveFoCoefficientSettings.mockRejectedValue(new Error("Enregistrement refusé."));
  actions.readFoCoefficientSettings.mockResolvedValue(response(1.11));
  render(table(initial));
  const input = screen.getByRole("textbox", { name: field });
  await user.type(input, "1,25");
  await user.click(screen.getByRole("button", { name: "Enregistrer" }));
  expect(await screen.findByText("Enregistrement refusé.")).toBeVisible();
  await waitFor(() => expect(input).not.toHaveAttribute("readonly"));
  expect(input).toHaveValue("1,25");
  expect(actions.readFoCoefficientSettings).toHaveBeenCalledExactlyOnceWith(initial.owner);
});
