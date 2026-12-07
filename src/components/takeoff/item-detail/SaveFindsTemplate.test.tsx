import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { SaveFindsTemplate } from "./SaveFindsTemplate";

const actions = vi.hoisted(() => ({ listPersonalTemplatesForFindsAction: vi.fn(), saveFindsPersonalTemplateAction: vi.fn() }));
vi.mock("@/app/dashboard/takeoff/gabarits/actions", () => actions);

const VIEWER = "company:member";
const TARGET = { id: "10000000-0000-4000-8000-000000000022", revision: 3, title: "Plomberie réutilisable" };
const ARTICLES = [
  { label: "Évacuation en PVC DN 125", unit: "m", qualifiers: { diameter: "DN 125" } },
  { label: "Évacuation en PVC DN 140", unit: "m", qualifiers: { diameter: "DN 140" } },
];

beforeEach(() => {
  actions.listPersonalTemplatesForFindsAction.mockReset().mockResolvedValue({ ok: true, data: [TARGET] });
  actions.saveFindsPersonalTemplateAction.mockReset();
});
afterEach(cleanup);

it("saves the named selection explicitly and resends the exact snapshot after a lost response", async () => {
  actions.saveFindsPersonalTemplateAction.mockRejectedValueOnce(new Error("response lost"))
    .mockResolvedValue({ ok: true, data: { title: "Évacuations", articleCount: 2 } });
  const measure = vi.fn((event) => event.preventDefault());
  const user = userEvent.setup();
  function editor(lines = ARTICLES) {
    return <form onSubmit={measure}><SaveFindsTemplate viewerKey={VIEWER} lines={lines} /></form>;
  }
  const { rerender } = render(editor());
  const disclosure = screen.getByRole("button", { name: "Enregistrer en gabarit personnel" });
  const controlled = document.getElementById(disclosure.getAttribute("aria-controls")!);
  expect(controlled).toHaveAttribute("hidden");
  await user.click(disclosure);
  expect(disclosure).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("heading", { name: "Gabarit personnel" })).toHaveFocus();
  const title = screen.getByRole("textbox", { name: "Nom du gabarit" });
  await user.type(title, "Évacuations");
  expect(actions.saveFindsPersonalTemplateAction).not.toHaveBeenCalled();
  const save = screen.getByRole("button", { name: "Enregistrer le gabarit" });
  await user.click(save);
  expect(await screen.findByRole("button", { name: "Réessayer l’enregistrement" })).toBeVisible();
  expect(title).toBeDisabled();
  expect(actions.saveFindsPersonalTemplateAction).toHaveBeenCalledExactlyOnceWith(VIEWER, {
    intent: expect.any(String), articles: ARTICLES, destination: { kind: "new", title: "Évacuations" },
  });
  const firstRequest = actions.saveFindsPersonalTemplateAction.mock.calls[0];
  await user.click(screen.getByRole("button", { name: "Fermer le gabarit" }));
  expect(disclosure).toHaveFocus();
  expect(controlled).toHaveAttribute("hidden");
  rerender(editor([{ ...ARTICLES[0], unit: "" }]));
  await user.click(screen.getByRole("button", { name: "Reprendre l’enregistrement du gabarit" }));
  await user.click(screen.getByRole("button", { name: "Réessayer l’enregistrement" }));
  expect(await screen.findByText(/2 articles enregistrés dans « Évacuations »/)).toBeVisible();
  expect(actions.saveFindsPersonalTemplateAction).toHaveBeenNthCalledWith(2, ...firstRequest);
  expect(screen.getByRole("link", { name: "Mes gabarits" })).toHaveAttribute("href", "/dashboard/takeoff/gabarits");
  expect(measure).not.toHaveBeenCalled();
});

it("appends only the edited articles to the selected personal template at its displayed revision", async () => {
  actions.saveFindsPersonalTemplateAction.mockResolvedValue({ ok: true, data: { title: TARGET.title, articleCount: 2 } });
  const user = userEvent.setup();
  render(<SaveFindsTemplate viewerKey={VIEWER} lines={ARTICLES} />);
  await user.click(screen.getByRole("button", { name: "Enregistrer en gabarit personnel" }));
  await user.selectOptions(await screen.findByRole("combobox", { name: "Destination" }), TARGET.id);
  await user.click(screen.getByRole("button", { name: "Enregistrer le gabarit" }));
  expect(await screen.findByText(/2 articles enregistrés dans « Plomberie réutilisable »/)).toBeVisible();
  expect(actions.listPersonalTemplatesForFindsAction).toHaveBeenCalledExactlyOnceWith(VIEWER);
  expect(actions.saveFindsPersonalTemplateAction).toHaveBeenCalledExactlyOnceWith(VIEWER, {
    intent: expect.any(String), articles: ARTICLES, destination: { kind: "existing", id: TARGET.id, revision: TARGET.revision },
  });
});
