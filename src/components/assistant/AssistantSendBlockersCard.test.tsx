import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import type { SendBlockersReading } from "@/lib/estimates/send-blockers";

import { AssistantSendBlockersCard } from "./AssistantSendBlockersCard";

const versionId = "2d394786-f391-4cc7-9052-c48f8f104203";
const line = (n: number) => ({ id: `2d394786-f391-4cc7-9052-c48f8f10420${n}`, title: `Ligne fictive ${n}` });

afterEach(cleanup);

function draw(reading: SendBlockersReading) {
  render(<AssistantSendBlockersCard reading={reading} />);
  return screen.getByRole("article", { name: "Contrôle d’envoi" });
}

it("lists the blockers then the warnings of the response, with their lines, the register and whether each can be forced", () => {
  const card = draw({
    draft: true, versionId, checkedAt: "2026-12-01T13:05:00.000Z",
    blocking: [
      { key: "missing_price", label: "Prix à saisir (libellé de l’entreprise)", description: "Une ligne sans prix part à 0 €.", severity: "blocking",
        count: 5, forcing: "admin", target: { kind: "lines", lines: [line(4), line(5), line(6)], more: 2 } },
      { key: "excluded_without_reason", label: "Motif à saisir", description: "Le motif reste interne.", severity: "blocking",
        count: 1, forcing: "never", target: { kind: "lines", lines: [line(7)], more: 0 } },
    ],
    warnings: [
      { key: "open_questions_pending", label: "Questions ouvertes à traiter", description: "Le registre a des points ouverts.", severity: "warning",
        count: 2, forcing: null, target: { kind: "register", href: "/dashboard/affaires/affaire-1?registerStatus=open" } },
      { key: "total_exceeds_budget", label: "Budget dépassé", description: "Le total dépasse le plafond.", severity: "warning",
        count: 1, forcing: null, target: { kind: "version" } },
    ],
  });

  const blocking = within(card).getByRole("region", { name: "Bloquants (2)" });
  const items = within(blocking).getAllByRole("listitem");
  expect(items.map((item) => item.textContent)).toEqual([
    "Prix à saisir (libellé de l’entreprise)Une ligne sans prix part à 0 €.Peut être forcé par un administrateurLigne fictive 4, Ligne fictive 5, Ligne fictive 6 et 2 autres",
    "Motif à saisirLe motif reste interne.Ne peut pas être forcéLigne fictive 7",
  ]);
  expect(within(items[0]).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])).toEqual(
    [4, 5, 6].map((n) => [line(n).title, `/dashboard/estimates/${versionId}/edit?focusItemId=${line(n).id}`]));

  const warnings = within(card).getByRole("region", { name: "Avertissements (2)" });
  expect(within(warnings).getByRole("link", { name: "Ouvrir le registre" })).toHaveAttribute("href", "/dashboard/affaires/affaire-1?registerStatus=open");
  // A warning is not forced, and a version flag names no line.
  expect(within(warnings).queryByText(/forcé/)).toBeNull();
  expect(within(warnings).getAllByRole("listitem")[1].textContent).toBe("Budget dépasséLe total dépasse le plafond.");
  expect(within(card).getByRole("time")).toHaveAttribute("dateTime", "2026-12-01T13:05:00.000Z");
  // It forces nothing and sends nothing: no action but its links.
  expect(within(card).queryByRole("button")).toBeNull();
});

it("leaves out an empty section", () => {
  const card = draw({
    draft: true, versionId, checkedAt: "2026-12-01T13:05:00.000Z", blocking: [],
    warnings: [{ key: "price_outlier", label: "Prix atypique", description: "Un prix sort de l’habitude.", severity: "warning", count: 1, forcing: null,
      target: { kind: "lines", lines: [line(4)], more: 0 } }],
  });
  expect(within(card).queryByRole("region", { name: /Bloquants/ })).toBeNull();
  expect(within(card).getByRole("region", { name: "Avertissements (1)" })).toBeVisible();
});

it("says the version can be sent when nothing blocks and nothing warns, and that an issued estimate is not checked", () => {
  expect(draw({ draft: true, versionId, checkedAt: "2026-12-01T13:05:00.000Z", blocking: [], warnings: [] }).textContent)
    .toContain("Aucun point bloquant ni avertissement : la version peut être envoyée.");
  cleanup();
  const issued = draw({ draft: false, message: "Ce devis n’est plus un brouillon : le contrôle d’envoi ne concerne que les brouillons." });
  expect(issued.textContent).toBe("Contrôle d’envoiCe devis n’est plus un brouillon : le contrôle d’envoi ne concerne que les brouillons.");
  expect(within(issued).queryByRole("region")).toBeNull();
});

it("lets the editor of the draft show a line itself instead of following the link", async () => {
  const user = userEvent.setup();
  const showLine = vi.fn((id: string) => id === line(4).id);
  render(<AssistantSendBlockersCard showLine={showLine} reading={{
    draft: true, versionId, checkedAt: "2026-12-01T13:05:00.000Z", warnings: [],
    blocking: [{ key: "missing_price", label: "Prix manquant", description: "Une ligne sans prix.", severity: "blocking", count: 1,
      forcing: "admin", target: { kind: "lines", lines: [line(4)], more: 0 } }],
  }} />);
  const link = screen.getByRole("link", { name: line(4).title });
  // Read after React's own listener, as the browser would decide to follow the link.
  const followed: boolean[] = [];
  const record = (event: MouseEvent) => followed.push(!event.defaultPrevented);
  document.addEventListener("click", record);
  await user.click(link);
  document.removeEventListener("click", record);
  expect(showLine).toHaveBeenCalledWith(line(4).id);
  expect(followed).toEqual([false]);
});
