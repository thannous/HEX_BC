import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { ApplyItemTemplateDialog } from "./ApplyItemTemplateDialog";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("./TakeoffItemListActions", () => ({ useRefreshItemList: () => refresh }));

const source = { kind: "company", template_key: "plomberie", template_revision: 2 } as const;
const preview = { kind: "preview", review_token: "ZmljdGlm." + "a".repeat(64), expected_revision: 3,
  source: { kind: "company", title: "Sanitaires", version: 2 }, retained_count: 1,
  sections: [{ title: "Lavabos", lines: [{ label: "Lavabo suspendu", unit: "m", change: "unit_conflict", current_unit: "u" }] }] };
const receipt = { kind: "recorded", revisionId: "2b6f990a-902b-473f-a56f-d92a29157541",
  revision: 4, contentSha256: "e".repeat(64), replayed: true };

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status });
}

async function openPreview() {
  render(<ApplyItemTemplateDialog projectId="affaire" options={[{ source, title: "Sanitaires" }]} />);
  fireEvent.click(screen.getByRole("button", { name: "Appliquer un gabarit" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sanitaires" }));
  fireEvent.click(screen.getByRole("button", { name: "Voir l’aperçu" }));
  return screen.findByRole("button", { name: "Confirmer l’application" });
}

afterEach(() => {
  vi.unstubAllGlobals();
  refresh.mockClear();
});

it("retries a lost confirmation using the same reviewed token and the same intent", async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(json({ ok: true, data: preview }))
    .mockRejectedValueOnce(new TypeError("fetch failed")).mockResolvedValueOnce(json({ ok: true, data: receipt }));
  vi.stubGlobal("fetch", request);
  const confirm = await openPreview();
  expect(screen.getByText("Unité conservée dans l’affaire · u")).toBeVisible();
  fireEvent.click(confirm);
  await screen.findByRole("alert");
  fireEvent.click(confirm);
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  const calls = request.mock.calls.map(([path, init]) => ({ path, method: init?.method, body: JSON.parse(String(init?.body)) }));
  const common = { path: "/api/affaires/affaire/takeoff/item-list/templates", method: "POST" };
  expect(calls[0]).toEqual({ ...common, body: { kind: "preview", source } });
  expect(calls[1]).toEqual({ ...common, body: { kind: "confirm", review_token: preview.review_token, intent_key: expect.any(String) } });
  expect(calls[2]).toEqual(calls[1]);
});

it("explains why an ambiguous match would create a separate poste before confirmation", async () => {
  const ambiguous = { ...preview, sections: [{ title: "Lavabos", lines: [
    { label: "Lavabo suspendu", unit: "u", change: "added", ambiguous_match: true },
  ] }] };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ ok: true, data: ambiguous })));
  await openPreview();
  expect(screen.getByText("Plusieurs correspondances possibles. Ce poste sera ajouté séparément.")).toBeVisible();
});

it("discards a refused review and requires a new selection before confirming again", async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(json({ ok: true, data: preview }))
    .mockResolvedValueOnce(json({ ok: false, error: { message: "La version a changé." } }, 409));
  vi.stubGlobal("fetch", request);
  fireEvent.click(await openPreview());
  expect(await screen.findByRole("alert")).toHaveTextContent("La version a changé.");
  expect(screen.queryByRole("button", { name: "Confirmer l’application" })).toBeNull();
  expect(screen.getByRole("button", { name: "Voir l’aperçu" })).toBeDisabled();
  expect(request).toHaveBeenCalledTimes(2);
});

it("names the choice by what it asks, describes the preview by what the list becomes, and the confirmation by what to check", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ ok: true, data: preview })));
  render(<ApplyItemTemplateDialog projectId="affaire" options={[{ source, title: "Sanitaires" }]} />);
  fireEvent.click(screen.getByRole("button", { name: "Appliquer un gabarit" }));
  expect(await screen.findByRole("dialog", { name: "Appliquer un gabarit" })).toBeVisible();
  // Nothing chosen yet: the preview cannot be asked.
  expect(screen.getByRole("button", { name: "Voir l’aperçu" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Sanitaires" }));
  fireEvent.click(screen.getByRole("button", { name: "Voir l’aperçu" }));
  const confirm = await screen.findByRole("button", { name: "Confirmer l’application" });
  expect(confirm).toBeEnabled();
  expect(confirm).toHaveAccessibleDescription(
    "Les mesures, corrections et preuves de l’affaire sont conservées.");
  expect(screen.getByRole("dialog")).toHaveAccessibleDescription(/^Liste après application 1\s*poste/);
  expect(screen.getByRole("dialog")).toHaveTextContent("Gabarit de l’entreprise · Sanitaires");
});

// The second review: the template's name was cut to one line, its end only in a tooltip.
it("names the template applied whole before the confirmation, never only in a tooltip", async () => {
  const title = "Sanitaires des logements collectifs, salles d’eau et cuisines, version validée avec le bureau d’études";
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ ok: true, data: { ...preview, source: { ...preview.source, title } } })));
  render(<ApplyItemTemplateDialog projectId="affaire" options={[{ source, title }]} />);
  fireEvent.click(screen.getByRole("button", { name: "Appliquer un gabarit" }));
  fireEvent.click(await screen.findByRole("button", { name: title }));
  fireEvent.click(screen.getByRole("button", { name: "Voir l’aperçu" }));
  await screen.findByRole("button", { name: "Confirmer l’application" });
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent(`Gabarit de l’entreprise · ${title}`);
  expect(screen.getByText(`Gabarit de l’entreprise · ${title}`)).toBeVisible();
  expect(screen.queryByTitle(title)).toBeNull();
  expect(screen.queryByTitle(`Gabarit de l’entreprise · ${title}`)).toBeNull();
});
