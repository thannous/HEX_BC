import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { GoogleDriveConnectionCard } from "./GoogleDriveConnectionCard";

afterEach(() => vi.unstubAllGlobals());

it("requires confirmation for all affaires before removing the displayed account grant", async () => {
  const account = {
    id: "22222222-2222-4222-8222-222222222222", email: "fixture@example.invalid", displayName: "Compte fictif",
    status: "active", writeEnabled: false, grantVersion: "44444444-4444-4444-8444-444444444444", connectedAt: "2026-10-29T10:00:00Z",
  };
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.body) {
      writes.push(JSON.parse(String(init.body)));
      return Response.json({ ok: true, data: { revoked: true, stillUsed: false } });
    }
    return Response.json({ ok: true, data: { enabled: true, writingAvailable: false, connection: writes.length ? null : account } });
  }));
  const user = userEvent.setup();
  render(<GoogleDriveConnectionCard />);
  const remove = await screen.findByRole("button", { name: "Retirer le compte Google" });
  await user.click(remove);
  const warning = within(screen.getByRole("alertdialog", { name: /toutes les affaires/ }));
  expect(warning.getByText(/vos collègues/)).toHaveTextContent(account.email);
  await user.click(warning.getByRole("button", { name: "Annuler" }));
  expect(writes).toEqual([]);
  await user.click(remove);
  await user.click(await screen.findByRole("button", { name: "Confirmer le retrait" }));
  expect(writes).toEqual([{ action: "disconnect", connectionId: account.id, grantVersion: account.grantVersion }]);
  expect(await screen.findByText(/accès Google révoqué/)).toBeVisible();
});
