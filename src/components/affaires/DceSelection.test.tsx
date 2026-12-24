import { useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Dossier } from "@/lib/affaires/dce-client";
import { workingFolder } from "@/lib/affaires/dce-workspace";
import { identify } from "@/lib/affaires/dce-triage";
import { studyWorkbook } from "@/lib/affaires/workbook-analysis";
import { fileTitle, matchingPdf } from "./dce-presentation";
import * as presentation from "./dce-presentation";
import { DceSelection } from "./DceSelection";
import { DceWorkspace, type DceInput } from "./DceWorkspace";
import * as client from "@/lib/affaires/dce-client";

vi.mock("@/components/documents/ContinuousPdfPreview", () => ({ default: () => null }));

const paths = [
  "Lot 21 Plomberie/CCTP.txt",
  "Lot 21 Plomberie/PLB-DET-019_Planning-general_Rev02.txt",
  "Plans/copie.txt",
  "Plans/maquette.nwd",
];
const files = paths.map((path, i) => ({ path, parts: [String(i === 2 ? 0 : i).repeat(64)], size: 10 }));
const dossier: Dossier = {
  id: "a".repeat(64), files, signals: files.map((f) => identify(f.path)),
  marks: { reader: "a".repeat(64), revision: 0, pinned: [], dismissed: [], read: [] },
};
const lot = "Lot 21 · Plomberie";

function Example({ submit, source = dossier }: { submit: () => void; source?: Dossier }) {
  const [view, setView] = useState<"overview" | "dossier">("overview");
  return (
    <DceSelection
      project="demo"
      dossier={source}
      view={view}
      navigate={setView}
      disabled={false}
      submit={submit}
    />
  );
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });

describe("Dossier de consultation", () => {
  beforeEach(() => {
    vi.spyOn(client, "saveDceDraft").mockImplementation(async (_project, _id, _receipt, revision) => revision + 1);
  });
  afterEach(() => {
    vi.mocked(client.saveDceDraft).mockRestore();
    if (vi.isMockFunction(client.saveDceMarks)) vi.mocked(client.saveDceMarks).mockRestore();
  });

  it("compare les indices dans la liste, même hors filtre, et annule le choix sans toucher aux originaux", async () => {
    const user = userEvent.setup();
    const docs = ["P01", "P02"].map((rev, i) => ({
      ...files[i], path: "Lot 21 Plomberie/FR-TEST-B1-L1-ARC-DR-P-81023_" + rev + "_Niveau.pdf",
    }));
    const signals = docs.map(({path}, i) => ({ ...identify(path), heading: { source: "Cartouche" as const, page: 1,
      number: "FR-TEST-B1-L1-ARC-DR-P-81023", revision: i ? "P02" : "P01", singleSheet: true, datedIndex: true,
      issueDate: i ? "2026-03-18" : "2025-12-01" } }));
    const source: Dossier = { ...dossier, files: docs, signals,
      draft: { lots: [lot], decisions: ["keep","keep"], confirmed: [], revision: 1 } };
    render(<DceSelection project="demo" view="dossier" dossier={source} disabled={false} submit={vi.fn()} navigate={vi.fn()} />);
    expect(client.saveDceDraft).not.toHaveBeenCalled();
    await user.click(button("Pour information 1"));
    await user.click(button(/Remplacé par l’indice P02/));
    expect(screen.getByText(/Indice P02 · 18\/03\/2026/)).toBeVisible();
    await user.click(button("Retenir uniquement la pièce 1"));
    expect(client.saveDceDraft).toHaveBeenLastCalledWith("demo",dossier.id,null,1,
      { lots:[lot], decisions:["keep","reference"], confirmed:[0,1] });
    await user.click(button("Annuler le dernier tri"));
    expect(client.saveDceDraft).toHaveBeenLastCalledWith("demo",dossier.id,null,2,
      { lots:[lot], decisions:["reference","keep"], confirmed:[] });
  });

  it("ouvre les principales des grands dossiers et reprend la lecture sans valider le tri", async () => {
    const user = userEvent.setup();
    const submit = vi.fn();
    const save = vi.spyOn(client, "saveDceMarks").mockImplementation(async (_project, _id, marks) => marks.revision + 1);
    const props = { project: "demo", view: "dossier" as const, submit, disabled: false, navigate: vi.fn() };
    const part = (id: string, names: string[]): Dossier => ({
      id: id.repeat(64),
      files: names.map((path, i) => ({ path, size: 12, parts: [id + i.toString(16).padStart(63, "0")] })),
      signals: names.map(name => identify(name)),
      marks: { reader: id.repeat(64), revision: 0, pinned: [], dismissed: [], read: [] },
      draft: { lots: [lot], decisions: names.map(() => "keep"), confirmed: [], revision: 7 },
    });
    const a = part("a", Array.from({length: 20}, (_, i) => "Notice-" + i + ".pdf"));
    const b = part("b", ["CCTP.pdf", "Synoptique.pdf"]);
    const initial = render(<DceSelection {...props} dossier={workingFolder([a,b])!} />);
    expect(button("Principales 2")).toHaveAttribute("aria-pressed", "true");
    expect(button("Retenues 22")).toBeVisible();
    expect(screen.queryByText("Notice 1")).toBeNull();
    await user.click(button("Commencer la lecture"));
    await user.click(await screen.findByRole("button", { name: "Marquer comme lue" }));
    expect(save).toHaveBeenCalledWith("demo", b.id, { ...b.marks, read: [0] });
    await user.click(button("Fermer l’aperçu"));
    await user.click(button(/Retirer des principales.*Synoptique/));
    expect(button("Principales 1")).toBeVisible();
    expect(save).toHaveBeenLastCalledWith("demo", b.id, { ...b.marks, revision: 1, read: [0], dismissed: [1], favorites: [] });
    await user.click(button("Retenues 22"));
    await user.click(button(/Ajouter aux principales.*Notice-1\.pdf/));
    expect(save).toHaveBeenLastCalledWith("demo", a.id, { ...a.marks, pinned: [1], favorites: [] });
    initial.unmount();
    const saved = save.mock.calls.map(([, , marks]) => ({ ...marks, revision: marks.revision + 1 }));
    render(<DceSelection {...props} dossier={workingFolder([{...b, marks: saved[1]}, {...a, marks: saved[2]}])!} />);
    expect(button("Principales 2")).toHaveAttribute("aria-pressed", "true");
    await user.click(button("Reprendre la lecture"));
    expect(await screen.findByRole("link", { name: "Télécharger l’original" }))
      .toHaveAttribute("href", client.endpoint("demo") + "?id=" + a.id + "&index=1");
    expect(client.saveDceDraft).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });

  it("distingue les plans déjà lus sans réécrire leurs cartouches ni les décisions confirmées", async () => {
    const user = userEvent.setup();
    const titles = ["Niveau 01 Eau froide", "Niveau 02 Évacuation"];
    const docs = titles.flatMap(title => [title + " RevB.pdf", title + " RevB.dwg"])
      .map((name, i) => ({ path: "Lot 21 Plomberie/" + name, size: 12, parts: [String(i).repeat(64)] }));
    const contact = "web: www.example.org";
    const signals = docs.map(({ path }) => ({ ...identify(path), heading: path.endsWith(".pdf")
      ? { source: "Cartouche" as const, title: contact, page: 1, revision: "B" } : undefined }));
    const source: Dossier = { ...dossier, files: docs, signals,
      draft: { revision: 1, lots: [lot], decisions: docs.map(() => "reference"), confirmed: [0, 1, 2, 3] } };
    render(<DceSelection project="demo" view="dossier" dossier={source} disabled={false}
      navigate={vi.fn()} submit={vi.fn()} />);
    await user.click(button("Pour information 4"));
    for (const title of titles) {
      const line = button("Détailler les deux fichiers · " + title + " RevB.pdf");
      expect(line).toHaveTextContent(title);
      expect(line).toHaveTextContent("Indice B");
      await user.click(line);
      expect(button(new RegExp(title + ".*Cartouche.*Indice B.*Nom d’origine"))).toBeVisible();
    }
    await user.click(button("Grouper les formats"));
    expect(screen.queryByText(contact)).toBeNull();
    for (const { path } of docs) {
      expect(screen.getByRole("combobox", { name: "Décision pour " + path })).toHaveValue("reference");
    }
    expect(signals[0].heading?.title).toBe(contact);
    expect(client.saveDceDraft).not.toHaveBeenCalled();
  });

  it("regroupe les formats sans propager les lectures, la recherche ou les décisions à la source", async () => {
    const user = userEvent.setup();
    const files = ["CCTP.docx", "CCTP.pdf", "Synoptique.pdf"].map((name, i) => ({
      path: "Lot 21 Plomberie/" + name, size: 12, parts: [String(i).repeat(64)],
    }));
    const source: Dossier = { ...dossier, files, signals: files.map(f => identify(f.path)),
      marks: { ...dossier.marks!, read: [0] },
      draft: { revision: 1, lots: [lot], decisions: ["keep", "keep", "keep"], confirmed: [] } };
    render(<DceSelection project="demo" view="dossier" dossier={source} disabled={false}
      navigate={vi.fn()} submit={vi.fn()} />);
    await user.click(button("Principales 3"));
    expect(screen.getByText("2 lignes pour 3 fichiers")).toBeVisible();
    const header = screen.getAllByText("Nature")[0];
    const badge = screen.getAllByText("CCTP")[0];
    expect(header.compareDocumentPosition(screen.getAllByText("Format")[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(badge.compareDocumentPosition(button("Aperçu de CCTP.pdf")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(button("Aperçu de CCTP.docx")).toHaveAttribute("aria-description", "CCTP · Lu");
    expect(screen.getByText("1 / 2 lues")).toBeVisible();
    await user.click(button("Grouper les formats"));
    expect(screen.getByText("1 / 3 lues")).toBeVisible();
    await user.click(button("Grouper les formats"));
    await user.click(button("Reprendre la lecture"));
    expect(await screen.findByRole("link", { name: "Télécharger l’original" }))
      .toHaveAttribute("href", client.endpoint("demo") + "?id=" + source.id + "&index=2");
    await user.click(button("Fermer l’aperçu"));
    await user.click(button("Retenues 3"));
    const search = screen.getByRole("searchbox", { name: "Rechercher une pièce" });
    await user.type(search, "docx");
    const decision = (format: string) => screen.getByRole("combobox", { name: "Décision pour Lot 21 Plomberie/CCTP." + format });
    expect(decision("docx")).toHaveValue("keep");
    await user.clear(search);
    await user.click(button(/Détailler les deux fichiers/));
    expect(client.saveDceDraft).not.toHaveBeenCalled();
    await user.selectOptions(decision("docx"), "reference");
    expect(decision("pdf")).toHaveValue("keep");
    expect(client.saveDceDraft).toHaveBeenLastCalledWith("demo", source.id, null, 1,
      { lots: [lot], decisions: ["reference", "keep", "keep"], confirmed: [0] });
  });

  it("annule les repères dans l’ordre inverse, en gardant la révision courante de chaque dépôt", async () => {
    const user = userEvent.setup();
    const save = vi.spyOn(client, "saveDceMarks").mockImplementation(async (_project, _id, marks) => marks.revision + 1);
    const part = (id: string, names: string[], revision: number): Dossier => ({
      id: id.repeat(64),
      files: names.map((path, i) => ({ path, size: 12, parts: [id + i.toString(16).padStart(63, "0")] })),
      signals: names.map(name => identify(name)),
      marks: { reader: id.repeat(64), revision, pinned: [], dismissed: [], read: [], favorites: [] },
      draft: { lots: [lot], decisions: names.map(() => "keep"), confirmed: [], revision: 1 },
    });
    const a = part("a", ["Nord/CCTP.pdf", "Nord/DPGF.xlsx"], 8);
    const b = part("b", ["Sud/CCTP.pdf"], 4);
    render(<DceSelection project="demo" view="dossier" dossier={workingFolder([a, b])!}
      disabled={false} navigate={vi.fn()} submit={vi.fn()} />);
    await user.click(button("Principales 3"));
    await user.click(button(/Retirer des principales.*Nord\/CCTP/));
    await user.click(button(/Ajouter aux favoris.*Sud/));
    await user.click(button(/Retirer des principales.*DPGF/));
    expect(button("Principales 1")).toBeVisible();
    expect(screen.getByText("3 annulations possibles", { exact: false })).toBeVisible();
    await user.click(button("Annuler"));
    expect(save).toHaveBeenLastCalledWith("demo", a.id, { ...a.marks, dismissed: [0], revision: 10 });
    expect(button("Annuler")).toHaveAttribute("aria-description", expect.stringContaining("Sud/CCTP.pdf"));
    await user.click(button("Annuler"));
    expect(save).toHaveBeenLastCalledWith("demo", b.id, { ...b.marks, revision: 5 });
    expect(button("Annuler")).toHaveAttribute("aria-description", expect.stringContaining("Nord/CCTP.pdf"));
    await user.click(button("Annuler"));
    expect(save).toHaveBeenLastCalledWith("demo", a.id, { ...a.marks, revision: 11 });
    expect(button("Principales 3")).toBeVisible();
    expect(button("Mes favoris 0")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Annuler" })).toBeNull();
    expect(client.saveDceDraft).not.toHaveBeenCalled();
  });

  it("ne rejoue pas une annulation si une autre session a changé les repères", async () => {
    const user = userEvent.setup();
    const save = vi.spyOn(client, "saveDceMarks").mockResolvedValueOnce(1).mockRejectedValueOnce(new Error("conflit"));
    const reload = vi.spyOn(client, "previewDce").mockResolvedValue({ marks: { ...dossier.marks, revision: 2, read: [0] } });
    try {
      render(<DceSelection project="demo" view="dossier" disabled={false} navigate={vi.fn()} submit={vi.fn()}
        dossier={{ ...dossier, draft: { revision: 1, lots: [lot], decisions: ["keep","keep","skip","review"], confirmed: [] } }} />);
      await user.click(button("Principales 1"));
      await user.click(button(/Retirer des principales.*CCTP/));
      await user.click(button("Annuler"));
      expect(button("Annuler")).toBeDisabled();
      await user.click(button("Recharger mes priorités"));
      expect(button("Principales 1")).toBeVisible();
      expect(screen.queryByRole("button", { name: "Annuler" })).toBeNull();
      expect(save).toHaveBeenCalledTimes(2);
    } finally {
      reload.mockRestore();
    }
  });

  it("garde les favoris personnels indépendants des principales et du tri après reclassement", async () => {
    const user = userEvent.setup();
    const save = vi.spyOn(client, "saveDceMarks").mockImplementation(async (_project, _id, marks) => marks.revision + 1);
    const props = { project: "demo", view: "dossier" as const, submit: vi.fn(), disabled: false, navigate: vi.fn() };
    const source: Dossier = { ...dossier, draft: { revision: 1, lots: [lot],
      decisions: ["keep", "keep", "skip", "review"], confirmed: [] } };
    const view = render(<DceSelection {...props} dossier={source} />);
    await user.click(button("Retenues 2"));
    await user.type(screen.getByRole("searchbox", { name: "Rechercher une pièce" }), "Planning");
    await user.click(button(/Ajouter aux favoris.*Planning/));
    expect(button("Principales 1")).toBeVisible();
    expect(save).toHaveBeenLastCalledWith("demo", dossier.id, { ...dossier.marks, favorites: [1] });
    view.unmount();
    render(<DceSelection {...props} dossier={{ ...source, marks: { ...save.mock.calls[0][2], revision: 1 },
      draft: { ...source.draft!, revision: 2, decisions: ["keep", "reference", "skip", "review"] } }} />);
    await user.click(button("Mes favoris 1"));
    expect(button(/Retirer des favoris.*Planning/)).toBeVisible();
    expect(screen.queryByRole("checkbox", { name: /Sélectionner/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Sélectionner/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Ajouter aux principales.*Planning/ })).toBeNull();
    await user.click(button(/Retirer des favoris.*Planning/));
    expect(button("Mes favoris 0")).toBeVisible();
    expect(client.saveDceDraft).not.toHaveBeenCalled();
    expect(props.submit).not.toHaveBeenCalled();
  });

  it("annule un retrait des principales et revient aux pièces à vérifier sur demande explicite", async () => {
    const user = userEvent.setup();
    const save = vi.spyOn(client, "saveDceMarks").mockImplementation(async (_project, _id, marks) => marks.revision + 1);
    const files = Array.from({ length: 22 }, (_, i) => ({
      path: i ? "Notice-" + i + ".pdf" : "CCTP.pdf", size: 12, parts: [i.toString(16).padStart(64, "0")],
    }));
    const source: Dossier = { ...dossier, files, signals: files.map(f => identify(f.path)),
      draft: { revision: 1, lots: [lot], decisions: files.map((_, i) => i === 21 ? "review" : "keep"), confirmed: [] } };
    const props = { project: "demo", dossier: source, disabled: false, submit: vi.fn(), navigate: vi.fn() };
    const page = render(<DceSelection {...props} view="dossier" />);
    await user.click(button(/Retirer des principales.*CCTP/));
    await user.click(button("Annuler"));
    expect(save).toHaveBeenLastCalledWith("demo", dossier.id, { ...dossier.marks, revision: 1 });
    expect(button("Principales 1")).toHaveAttribute("aria-pressed", "true");
    page.rerender(<DceSelection {...props} view="overview" />);
    await user.click(button("Vérifier les pièces"));
    page.rerender(<DceSelection {...props} view="dossier" />);
    expect(button("À vérifier 1")).toHaveAttribute("aria-pressed", "true");
    await user.click(button("Revoir les lots"));
    page.rerender(<DceSelection {...props} view="overview" />);
    await user.click(button("Vérifier les pièces"));
    page.rerender(<DceSelection {...props} view="dossier" />);
    expect(button("À vérifier 1")).toHaveAttribute("aria-pressed", "true");
    expect(client.saveDceDraft).not.toHaveBeenCalled();
  });

  it("conserve le dernier état confirmé en cas de conflit et recharge uniquement les priorités", async () => {
    const user = userEvent.setup();
    const marks = { reader: dossier.id, revision: 0, pinned: [], dismissed: [], read: [] };
    const save = vi.spyOn(client, "saveDceMarks").mockRejectedValue(new Error("conflit"));
    const reload = vi.spyOn(client, "previewDce").mockResolvedValue({ marks: { ...marks, revision: 1, dismissed: [0] } });
    try {
      render(<DceSelection project="demo" view="dossier" submit={vi.fn()} navigate={vi.fn()} disabled={false}
        dossier={{ ...dossier, marks, draft: { revision: 1, lots: [lot], decisions: ["keep","keep","skip","review"], confirmed: [] } }} />);
      await user.click(button("Principales 1"));
      await user.click(button(/Retirer des principales.*CCTP/));
      expect(button(/Retirer des principales.*CCTP/)).toBeDisabled();
      await user.click(button("Recharger mes priorités"));
      expect(button("Principales 0")).toBeVisible();
      await user.click(button("Voir les retenues pour ajouter un signet"));
      expect(button(/Ajouter aux principales.*CCTP/)).toBeEnabled();
      expect(save).toHaveBeenCalledTimes(1);
      reload.mockResolvedValueOnce({ marks: { ...marks, reader: "b".repeat(64) } });
      await user.click(button(/Ajouter aux principales.*CCTP/));
      await user.click(button("Recharger mes priorités"));
      expect(screen.getByRole("alert")).toHaveTextContent("Le compte a changé");
      expect(button(/Ajouter aux principales.*CCTP/)).toBeDisabled();
      expect(client.saveDceDraft).not.toHaveBeenCalled();
    } finally {
      reload.mockRestore();
    }
  });

  it("retrouve un plan dans tous les imports et enregistre au bon emplacement", async () => {
    const user = userEvent.setup();
    const part = (id: string, name: string, confirmed: number[]): Dossier => ({
      id: id.repeat(64), files: [{ path: name, size: 12, parts: [id.repeat(64)] }],
      signals: [identify(name)], draft: { lots: [lot], decisions: ["keep"], confirmed, revision: 7 },
    });
    const first = part("a","A/Notice.pdf",[0]);
    const second = part("b","B/Plan-71002.pdf",[]);
    const props = { project: "demo", view: "dossier" as const, version: {id:"v",number:1},
      submit: vi.fn(), disabled: false, navigate: vi.fn(), onBusy: vi.fn() };
    const initial = render(<DceSelection {...props} dossier={workingFolder([first,second])!} />);
    expect(button("Base du chiffrage 1")).toHaveAttribute("aria-pressed", "true");
    await user.type(screen.getByRole("searchbox"), "71002");
    await user.click(button(/Aperçu de.*71002/));
    expect(await screen.findByRole("link",{ name:"Télécharger l’original" }))
      .toHaveAttribute("href",client.endpoint("demo")+"?id="+second.id+"&index=0");
    await user.click(button("Valider"));
    expect(client.saveDceDraft).toHaveBeenCalledTimes(1);
    expect(client.saveDceDraft).toHaveBeenCalledWith("demo",second.id,null,7,
      {lots:[lot],decisions:["keep"],confirmed:[0]});
    initial.unmount();
    render(<DceSelection {...props} dossier={workingFolder([part("b","B/Plan-71002.pdf",[0]),first])!} />);
    expect(button("Base du chiffrage 2")).toHaveAttribute("aria-pressed","true");
    expect(button(/Aperçu de.*71002/)).toBeVisible();
  });

  it("reopens the validated lot and the confirmed piece before adding any documents", async () => {
    const user = userEvent.setup();
    const submit = vi.fn();
    const files = ["Lot 21 Plomberie/Plan Plomberie.pdf", "Lot 22 Ventilation/Plan Ventilation.pdf"].map((path, i) => ({
      path, size: 12, parts: [String(i).repeat(64)],
    }));
    const source = { ...dossier, files, signals: files.map(f => identify(f.path)) };
    const props = { project: "demo", view: "dossier" as const, submit, disabled: false, navigate: vi.fn() };
    const initial = render(<DceSelection {...props} dossier={source} />);
    await user.click(screen.getByRole("checkbox", { name: /Lot 22/ }));
    expect(client.saveDceDraft).not.toHaveBeenCalled();
    await user.click(button("Valider les lots"));
    expect(client.saveDceDraft).toHaveBeenCalledWith("demo", dossier.id, null, 0,
      { lots: [lot], decisions: ["keep", "reference"], confirmed: [] });
    await user.click(button(/Aperçu de.*Plomberie/));
    await user.click(await screen.findByRole("button", { name: "Valider" }));
    const draft: client.Triage = { lots: [lot], decisions: ["keep", "reference"], confirmed: [0] };
    expect(client.saveDceDraft).toHaveBeenLastCalledWith("demo", dossier.id, null, 1, draft);
    initial.unmount();
    render(<DceSelection {...props} dossier={{ ...source, draft: { ...draft, revision: 2 } }} />);
    expect(screen.getByText("Tri enregistré")).toBeVisible();
    await user.click(button(/Aperçu de.*Plomberie/));
    expect(await screen.findByRole("button", { name: "Validé" })).toBeDisabled();
    await user.click(button("Fermer l’aperçu"));
    await user.click(button("Revoir les lots"));
    expect(screen.getByRole("checkbox", { name: /Lot 22/ })).not.toBeChecked();
    await user.click(screen.getByRole("checkbox", { name: /Lot 21/ }));
    await user.click(screen.getByRole("checkbox", { name: /Lot 22/ }));
    await user.click(button("Valider les lots"));
    expect(client.saveDceDraft).toHaveBeenLastCalledWith("demo", dossier.id, null, 2,
      { lots: ["Lot 22 · Ventilation"], decisions: ["keep", "keep"], confirmed: [0] });
    expect(submit).not.toHaveBeenCalled();
  });

  it("waits for the server and keeps the proposed edit open when validation fails", async () => {
    const user = userEvent.setup();
    const files = [{ path: "Lot 21 Plomberie/Plan.pdf", size: 12, parts: ["0".repeat(64)] }];
    const source = { ...dossier, files, signals: files.map(f => identify(f.path)) };
    render(<DceSelection project="demo" view="dossier" dossier={source}
      submit={vi.fn()} disabled={false} navigate={vi.fn()} />);
    vi.mocked(client.saveDceDraft).mockRejectedValueOnce(new Error("Dépôt indisponible"));
    await user.click(button("Valider les lots"));
    expect(screen.getByRole("alert")).toHaveTextContent("Dépôt indisponible");
    await user.click(button("Valider les lots"));
    await user.click(button(/Aperçu de/));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(dialog.getByRole("button", { name: "Écarter" }));
    vi.mocked(client.saveDceDraft).mockRejectedValueOnce(new Error("Tri modifié ailleurs"));
    await user.click(dialog.getByRole("button", { name: "Valider" }));
    expect(dialog.getByRole("alert")).toHaveTextContent("Tri modifié ailleurs");
    expect(dialog.getByRole("button", { name: "Écarter" })).toHaveAttribute("aria-pressed", "true");
    expect(dialog.queryByText("Validé")).toBeNull();
    await user.click(dialog.getByRole("button", { name: "Valider" }));
    expect(dialog.getByRole("button", { name: "Validé" })).toBeDisabled();
  });

  it.each([1, 2])("preserves an unnumbered trade and manual decisions after finding %i numbered lots", async (count) => {
    const user = userEvent.setup();
    const submit = vi.fn();
    const path = "Plomberie/DPGF.xlsx";
    const files = [{ path, size: 12, parts: ["1".repeat(64)] }];
    const signal = identify(path, "Plomberie");
    const source = { ...dossier, files, signals: [signal], legacy: true };
    const study = studyWorkbook(Array.from({ length: count }, (_, i) => ({
      name: "Lot " + (21 + i) + " Plomberie", state: "read", truncated: false, uncached: false, rows: [],
    })));
    const view = (value: Dossier) => <DceSelection project="demo" view="dossier" dossier={value} submit={submit}
      disabled={false} navigate={vi.fn()} />;
    const { rerender } = render(view(source));
    await user.click(button("Valider les lots"));
    await user.selectOptions(screen.getByRole("combobox"), "skip");
    rerender(view({ ...source, legacy: false, signals: [{ ...signal, study }] }));
    await user.click(button("Revoir les lots"));
    const previous = screen.getByRole("checkbox", { name: /^Plomberie/ });
    expect(previous).toBeChecked();
    expect(screen.queryByText(/Changer de lots remplace/)).toBeNull();
    expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(1);
    if (count === 1) expect(previous).toHaveAccessibleName(/Lot 21/);
    else expect(screen.getAllByRole("checkbox", { checked: false })).toHaveLength(2);
    await user.click(previous);
    expect(button("Valider les lots")).toBeDisabled();
    await user.click(previous);
    await user.click(button("Valider les lots"));
    expect(button("Écartées 1")).toBeVisible();
    expect(submit).not.toHaveBeenCalled();
  });

  it("restores manual decisions and receipt order after reopening a split trade alongside another trade", async () => {
    const user = userEvent.setup();
    const submit = vi.fn();
    const files = ["Liste.xlsx", "Ventilation/CCTP.txt"].map((path, i) => ({ path, size: 12, parts: [String(i)] }));
    const study = studyWorkbook(["Lot 21 Plomberie", "Lot 22 Plomberie"].map(name => ({
      name, state: "read", truncated: false, uncached: false, rows: [],
    })));
    const source: Dossier = {
      ...dossier, files, signals: [{ ...identify(files[0].path), study }, identify(files[1].path)],
      choice: {
        lots: ["Plomberie", "Ventilation"], decisions: ["skip", "keep"],
        operation: "demo", done: [], receipt: "r", finished: false,
      },
    };
    render(<DceSelection project="demo" view="dossier" dossier={source} submit={submit}
      disabled={false} navigate={vi.fn()} />);
    await user.click(button("Revoir les lots"));
    expect(screen.getByRole("checkbox", { name: /Ventilation/ })).toBeChecked();
    expect(screen.getByRole("textbox", { name: /Autres lots/ })).toHaveValue("Plomberie");
    expect(screen.queryByText(/Changer de lots remplace/)).toBeNull();
    await user.click(button("Valider les lots"));
    expect(button("Écartées 1")).toBeVisible();
    await user.click(button("Ajouter la sélection (1)"));
    expect(submit).toHaveBeenCalledWith({ lots: ["Plomberie", "Ventilation"], decisions: ["skip", "keep"] });
  });

  it("reconciles all 242 synthetic originals and keeps manual choices when enriching the reading", async () => {
    const user = userEvent.setup();
    const submit = vi.fn();
    const inventory = Array.from({ length: 242 }, (_, i) => {
      const path = i < 67 ? "Lot 21/Plan niveau " + i + ".pdf"
        : i < 81 ? "Copies/Plan " + i + ".pdf"
        : i < 86 ? "Interfaces/Planning " + i + ".txt"
        : i === 86 ? "Lot 21/Liste.xlsx" : i === 87 ? "Garde.txt"
        : i < 98 ? "Autres/Original " + i + ".nwd" : "Lot 22 Ventilation/Annexe " + i + ".txt";
      return { path, size: 12, parts: [(i >= 67 && i < 81 ? i - 67 : i).toString(16).padStart(64, "0")] };
    });
    const source = { ...dossier, files: inventory, signals: inventory.map((f, i) => identify(f.path, i === 86 ? "" : undefined)) };
    const view = (value: Dossier) => <DceSelection project="demo" view="dossier" dossier={value} submit={submit}
      disabled={false} navigate={vi.fn()} />;
    const { rerender } = render(view({ ...source, legacy: true }));
    await user.click(screen.getByRole("checkbox", { name: /Lot 22 · Ventilation/ }));
    await user.click(button("Valider les lots"));
    for (const label of ["Toutes 242", "Retenues 67", "À vérifier 7", "Pour information 154", "Écartées 14"])
      expect(button(label)).toBeVisible();
    await user.click(button("Écartées 14"));
    expect(screen.getByText("Écartée (doublon exact) · pièce 1")).toBeVisible();
    await user.click(button("À vérifier 7"));
    await user.selectOptions(screen.getByRole("combobox", { name: /Décision pour .*Liste.xlsx/ }), "skip");
    const signals = source.signals.slice();
    signals[86] = identify(inventory[86].path, "Plomberie");
    rerender(view({ ...source, signals }));
    await user.click(button("Revoir les lots"));
    await user.click(button("Valider les lots"));
    expect(button("Écartées 15")).toBeVisible();
    expect(button("À vérifier 6")).toBeVisible();
    expect(submit).not.toHaveBeenCalled();
  });

  it("explains exact duplicates and offers a reading order without changing triage or the original indices", async () => {
    const user = userEvent.setup();
    const submit = vi.fn();
    const files = ["Plan de détail.pdf", "Plan général.pdf", "Copie renommée.pdf", "Synoptique.pdf"].map(
      (path, i) => ({ path: "Lot 21 Plomberie/" + path, size: 60 * 1024 ** 2, parts: [String(i === 2 ? 1 : i).repeat(64)] }),
    );
    const source: Dossier = {
      ...dossier,
      files,
      signals: files.map((f) => identify(f.path)),
      choice: {
        lots: [lot], decisions: ["reference", "reference", "review", "reference"],
        operation: "a", receipt: "r", done: [], finished: true,
      },
    };
    render(<DceSelection project="demo" dossier={source} view="dossier" submit={submit} disabled={false} navigate={vi.fn()} />);
    expect(button(/Doublons exacts.*Empreintes SHA-256 identiques/)).toBeVisible();
    await user.click(button("Toutes 4"));
    await user.type(screen.getByRole("searchbox"), "général");
    expect(button(/Aperçu de\s*Plan général/)).toBeVisible();
    expect(screen.queryByText("À lire en premier")).toBeNull();
    await user.clear(screen.getByRole("searchbox"));
    const plans = button("Plans à étudier 3");
    plans.focus();
    await user.keyboard("{Enter}");
    expect(plans).toHaveAttribute("aria-pressed", "true");
    expect(button(/1\. Plans d’ensemble/)).toHaveAttribute("aria-expanded", "true");
    expect(button(/3\. Détails et coupes/)).toHaveAttribute("aria-expanded", "false");
    await user.click(button("Commencer la lecture"));
    const dialog = within(await screen.findByRole("dialog"));
    const original = () => dialog.getByRole("link", { name: "Télécharger l’original" });
    expect(original()).toHaveAttribute("href", expect.stringContaining("&index=1"));
    await user.click(dialog.getByRole("button", { name: "Pièce suivante" }));
    expect(original()).toHaveAttribute("href", expect.stringContaining("&index=3"));
    await user.click(dialog.getByRole("button", { name: "Pièce suivante" }));
    expect(original()).toHaveAttribute("href", expect.stringContaining("&index=0"));
    await user.click(dialog.getByRole("button", { name: "Fermer l’aperçu" }));
    await user.click(button("Toutes 4"));
    expect(button("À vérifier 1")).toBeVisible();
    expect(button("Pour information 3")).toBeVisible();
    expect(submit).not.toHaveBeenCalled();
  });

  it("keeps all originals searchable without reformatting file names while editing lots", async () => {
    const user = userEvent.setup();
    const format = vi.spyOn(presentation, "presentRow");
    try {
      const { container } = render(<DceSelection
        project="demo" dossier={dossier} disabled={false}
        submit={vi.fn()} view="dossier" navigate={vi.fn()}
      />);
      const originals = [...container.querySelectorAll("a[download]")];
      expect(originals.map(link => link.textContent)).toEqual(paths);
      const extra = screen.getByRole("textbox", { name: /Autres lots/ });
      await user.type(extra, "Isolation");
      expect(format).not.toHaveBeenCalled();
      expect(container.querySelector("a[download]")).toBe(originals[0]);
      await user.click(button("Valider les lots"));
      expect(format).toHaveBeenCalledWith(
        expect.objectContaining({ file: dossier.files[0] }), [lot, "Isolation"],
      );
      expect(screen.getByText("Tri des pièces")).toBeVisible();
    } finally {
      format.mockRestore();
    }
  });

  it("only offers one PDF with the complete original drawing name and revision", () => {
    const drawing = "Réseau_indA.dwg";
    const same = { name: "Réseau_indA.PDF".normalize("NFD") };
    const other = { name: "Réseau_indB.pdf" };
    expect(matchingPdf(drawing, [same, other])).toBe(same);
    expect(matchingPdf(drawing, [other])).toBeUndefined();
    expect(matchingPdf(drawing, [same, { name: "réseau_inda.pdf" }])).toBeUndefined();
    expect(matchingPdf("Réseau_indA.ifc", [same])).toBeUndefined();
  });

  it("limits the two CAD formats independently and leaves NWD in details", async () => {
    const user = userEvent.setup();
    const originals = ["Plan A.dwg", "Plan B.IFC", "Plan C.nwd"].map((path, i) => ({
      path, size: 400 * 1024 ** 2, parts: [String(i).repeat(64)],
    }));
    const source: Dossier = {
      ...dossier, files: originals, signals: originals.map(f => identify(f.path)),
      choice: { lots: [lot], decisions: ["reference", "reference", "reference"],
        operation: "a", receipt: "r", done: [], finished: true },
    };
    const submit = vi.fn();
    render(<DceSelection project="demo" dossier={source} view="dossier" submit={submit} disabled={false} navigate={vi.fn()} />);
    await user.type(screen.getByRole("searchbox"), "plan");
    expect(screen.queryByRole("button", { name: /Aperçu de.*Plan C/ })).toBeNull();
    await user.click(button(/Aperçu de.*Plan A/));
    const dialog = within(await screen.findByRole("dialog"));
    expect(await dialog.findByText(/dépasse 50 Mio/)).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "Pièce suivante" }));
    expect(await dialog.findByText(/dépasse 384 Mio/)).toBeVisible();
    expect(dialog.getByRole("button", { name: "Pièce suivante" })).toBeDisabled();
    expect(submit).not.toHaveBeenCalled();
  });

  it("only commits explicit preview decisions, including when moving through a filtered list", async () => {
    const user = userEvent.setup();
    const submit = vi.fn();
    const files = ["Plan A.pdf", "Note.pdf", "Plan B.pdf"].map((path, i) => ({
      path, size: 60 * 1024 ** 2, parts: [String(i).repeat(64)],
    }));
    const source: Dossier = {
      ...dossier, files, signals: files.map(f => identify(f.path)),
      choice: { lots: [lot], decisions: ["review", "review", "review"],
        operation: "a", receipt: "r", done: [], finished: true },
    };
    render(<DceSelection project="demo" dossier={source} view="dossier" submit={submit} disabled={false} navigate={vi.fn()} />);
    await user.type(screen.getByRole("searchbox"), "Plan");
    await user.click(button(/Aperçu de.*Plan A/));
    const dialog = within(await screen.findByRole("dialog"));
    const action = (name: string) => dialog.getByRole("button", { name });
    expect(action("Fichier précédent")).toBeDisabled();
    expect(action("Retenir")).toBeDisabled();
    expect(action("Valider")).toBeDisabled();
    await user.click(action("Écarter"));
    await user.click(action("Fichier suivant"));
    expect(dialog.getByRole("alert")).toHaveTextContent("Choix non validé");
    await user.click(action("Passer sans valider"));
    expect(dialog.getByText("Plan B.pdf")).toBeVisible();
    expect(action("Fichier suivant")).toBeDisabled();
    await user.click(action("Fichier précédent"));
    expect(action("À vérifier")).toHaveAttribute("aria-pressed", "true");
    await user.click(action("Pour information"));
    await user.click(action("Valider"));
    expect(action("Validé")).toBeDisabled();
    await user.click(action("Fichier suivant"));
    await user.click(action("Écarter"));
    await user.click(action("Pièce précédente"));
    await user.click(action("Valider et passer"));
    expect(dialog.getByText("Plan A.pdf")).toBeVisible();
    expect(action("Validé")).toBeDisabled();
    expect(action("Pour information")).toHaveAttribute("aria-pressed", "true");
    await user.click(action("Écarter"));
    await user.click(action("Fermer l’aperçu"));
    await user.click(action("Fermer sans valider"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("searchbox")).toHaveValue("Plan");
    expect(button("Pour information 1")).toBeVisible();
    expect(button("À vérifier 1")).toBeVisible();
    expect(button("Écartées 1")).toBeVisible();
    await user.click(button("Annuler le dernier tri"));
    expect(button("À vérifier 2")).toBeVisible();
    expect(submit).not.toHaveBeenCalled();
  });

  it("resumes a pending decision on the right piece after a return via the overview", async () => {
    const user = userEvent.setup();
    const files = ["Plan A.pdf", "Plan B.pdf"].map((path, i) => ({
      path, size: 60 * 1024 ** 2, parts: [String(i).repeat(64)],
    }));
    const source: Dossier = {
      ...dossier, files, signals: files.map(f => identify(f.path)),
      choice: { lots: [lot], decisions: ["review", "review"],
        operation: "a", receipt: "r", done: [], finished: true },
    };
    const props = { project: "demo", dossier: source, submit: vi.fn(), disabled: false, navigate: vi.fn() };
    const { rerender } = render(<DceSelection {...props} view="dossier" />);
    await user.click(button(/Aperçu de.*Plan A/));
    const reader = within(await screen.findByRole("dialog"));
    await user.click(reader.getByRole("button", { name: "Fichier suivant" }));
    await user.click(reader.getByRole("button", { name: "Pour information" }));
    rerender(<DceSelection {...props} view="overview" />);
    expect(screen.queryByRole("dialog")).toBeNull();
    rerender(<DceSelection {...props} view="dossier" />);
    const reopened = within(await screen.findByRole("dialog"));
    expect(reopened.getByText("Plan B.pdf")).toBeVisible();
    expect(reopened.getByText("À valider")).toBeVisible();
    await user.click(reopened.getByRole("button", { name: "Fermer l’aperçu" }));
    await user.click(reopened.getByRole("button", { name: "Valider et fermer" }));
    expect(button("Pour information 1")).toBeVisible();
    expect(screen.getByRole("combobox", { name: /Plan A/ })).toHaveValue("review");
    expect(props.submit).not.toHaveBeenCalled();
  });

  it("limits large previews and closes the sheet on history navigation without losing the filter", async () => {
    const user = userEvent.setup();
    const large = ["Plan A.pdf", "Plan B.png"].map((path, i) => ({
      path,
      size: 60 * 1024 ** 2,
      parts: [String(i).repeat(64)],
    }));
    const source: Dossier = {
      ...dossier,
      files: large,
      signals: large.map((f) => identify(f.path)),
      choice: {
        lots: [lot],
        decisions: ["reference", "reference"],
        operation: "a",
        receipt: "r",
        done: [],
        finished: true,
      },
    };
    const props = { project: "demo", dossier: source, submit: vi.fn(), disabled: false, navigate: vi.fn() };
    const { rerender } = render(<DceSelection {...props} view="dossier" />);
    await user.type(screen.getByRole("searchbox"), "plan");
    await user.click(button(/Aperçu de.*Plan A/));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/dépasse 50 Mio/)).toBeVisible();
    expect(within(dialog).queryByRole("img")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Plein écran" }));
    await user.click(within(dialog).getByRole("button", { name: "Pièce suivante" }));
    expect(within(dialog).getByText("Plan B.png")).toBeVisible();
    expect(within(dialog).queryByRole("img")).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Quitter le plein écran" })).toBeVisible();
    expect(within(dialog).getByRole("link", { name: "Télécharger l’original" })).toHaveAttribute(
      "href",
      expect.stringContaining("&index=1"),
    );
    rerender(<DceSelection {...props} view="overview" />);
    expect(screen.queryByRole("dialog")).toBeNull();
    rerender(<DceSelection {...props} view="dossier" />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("searchbox")).toHaveValue("plan");
    expect(props.submit).not.toHaveBeenCalled();
  });

  it("offers a compact supplement during triage and routes loose files separately from deposits", async () => {
    const user = userEvent.setup();
    const listing = vi.spyOn(client, "previewDce").mockResolvedValue({ ids: [dossier.id] });
    const open = vi.spyOn(client, "openDce").mockResolvedValue(dossier);
    const upload = vi.fn(), drive = vi.fn();
    document.addEventListener("cockpit-open-surface", upload);
    document.addEventListener("affaire-open-google-drive-import", drive);
    try {
      render(<DceWorkspace integrated emptyStep={<p>Premier import</p>} projectId="demo" view="dossier" navigate={vi.fn()} onReload={vi.fn()} />);
      await screen.findByRole("button", { name: "Valider les lots" });
      expect(screen.queryByText("Premier import")).toBeNull();
      const add = button("Ajouter des pièces complémentaires");
      await user.click(add);
      expect(upload).toHaveBeenCalledWith(expect.objectContaining({ detail: expect.objectContaining({ projectId: "demo", triggerFilePicker: true }) }));
      const file = new File(["Exemple"], "Note.txt");
      fireEvent.drop(add, { dataTransfer: { files: [file] } });
      expect(upload).toHaveBeenLastCalledWith(expect.objectContaining({ detail: expect.objectContaining({ files: [file] }) }));
      await user.click(button("Choisir dans Drive"));
      expect(drive).toHaveBeenCalledWith(expect.objectContaining({ detail: expect.objectContaining({ projectId: "demo" }) }));
      await user.click(button("Gérer les dépôts"));
      expect(button("Choisir un ZIP")).toBeVisible();
      expect(button("Choisir un dossier")).toBeVisible();
      expect(client.saveDceDraft).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener("cockpit-open-surface", upload);
      document.removeEventListener("affaire-open-google-drive-import", drive);
      listing.mockRestore();
      open.mockRestore();
    }
  });

  it("leaves a dossier that already holds pieces to its desk until a deposit is asked for", async () => {
    const listing = vi.spyOn(client, "previewDce").mockResolvedValue({ ids: [] });
    const input = { current: null as DceInput | null };
    const onReferences = vi.fn();
    try {
      render(<DceWorkspace quiet inputRef={input} onReferences={onReferences} version={{ id: "version", number: 4 }}
        projectId="demo" view="dossier" navigate={vi.fn()} onReload={vi.fn()} />);
      await waitFor(() => expect(onReferences).toHaveBeenLastCalledWith(4));
      expect(screen.queryByRole("button")).toBeNull();
      act(() => input.current!.open());
      expect(await screen.findByRole("button", { name: "Choisir un dossier" })).toBeEnabled();
      expect(button("Choisir un ZIP")).toBeEnabled();
      await userEvent.click(button("Fermer le dépôt"));
      expect(screen.queryByRole("button")).toBeNull();
    } finally {
      listing.mockRestore();
    }
  });

  it("keeps onboarding only for an empty inventory and requests every cached deposit", async () => {
    const listing = vi.spyOn(client, "previewDce").mockResolvedValueOnce({ ids: [] })
      .mockResolvedValue({ ids: [dossier.id, "b".repeat(64)] });
    const open = vi.spyOn(client, "openDce").mockResolvedValue(dossier);
    try {
      const props = { integrated: true, emptyStep: <p>Premier import</p>, view: "dossier" as const, navigate: vi.fn(), onReload: vi.fn() };
      const view = render(<DceWorkspace key="empty" projectId="empty" deferPreview {...props} />);
      const initial = screen.getByText("Premier import");
      expect(listing).not.toHaveBeenCalled();
      view.rerender(<DceWorkspace key="empty" projectId="empty" {...props} />);
      expect(listing).toHaveBeenCalledOnce();
      expect(screen.getByText("Premier import")).toBe(initial);
      view.rerender(<DceWorkspace key="many" projectId="many" {...props} />);
      await userEvent.click(await screen.findByRole("button", { name: "Gérer les dépôts" }));
      expect(screen.queryByText("Premier import")).toBeNull();
      expect(button(/Reprendre le dépôt/)).toBeVisible();
      expect(screen.queryByRole("button", { name: /Ouvrir le dépôt aaaaaaaa/ })).toBeNull();
      expect(open.mock.calls.map(call => call[1])).toEqual([dossier.id, "b".repeat(64)]);
    } finally {
      listing.mockRestore();
      open.mockRestore();
    }
  });

  it("restores the latest triage after a conflict on the only deposit without running extraction", async () => {
    const user = userEvent.setup();
    const listing = vi.spyOn(client, "previewDce").mockResolvedValueOnce({ ids: [dossier.id] })
      .mockResolvedValueOnce({ draft: {
        lots: [lot], decisions: ["keep", "reference", "skip", "reference"], confirmed: [0, 1], revision: 3,
      } });
    const open = vi.spyOn(client, "openDce").mockResolvedValueOnce(dossier);
    try {
      vi.mocked(client.saveDceDraft).mockRejectedValueOnce(new Error("Le tri a changé."));
      render(<DceWorkspace projectId="demo" view="dossier" navigate={vi.fn()} onReload={vi.fn()} />);
      await user.click(await screen.findByRole("button", { name: "Valider les lots" }));
      await user.click(button("Recharger le tri enregistré"));
      expect(button("Retenues 1")).toBeVisible();
      await user.click(button("Écartées 1"));
      expect(within(screen.getByRole("combobox")).getByRole("option", { name: "Retenir" })).toBeDisabled();
      await user.click(button("Sélectionner la pièce"));
      expect(button(/^Retenir/)).toBeDisabled();
      expect(open).toHaveBeenCalledTimes(1);
      expect(listing).toHaveBeenLastCalledWith("demo", { preview: "open", id: dossier.id });
    } finally {
      listing.mockRestore();
      open.mockRestore();
    }
  });

  it("preserves both explicit decisions for identical revisions from an older receipt", async () => {
    const user = userEvent.setup();
    const files = ["Lot 21 Plomberie/Plan_RevA.pdf", "Lot 21 Plomberie/Plan_RevB.pdf",
      "Lot 22 Ventilation/Note.txt"].map((path, i) => ({ path, size: 12, parts: [String(i === 2 ? 1 : 0).repeat(64)] }));
    const source: Dossier = {
      ...dossier, files, signals: files.map(f => identify(f.path)),
      choice: {
        lots: [lot], decisions: ["keep", "skip", "reference"], operation: "old", receipt: "r", done: [], finished: true,
      },
    };
    render(<DceSelection project="demo" dossier={source} view="dossier" submit={vi.fn()} disabled={false} navigate={vi.fn()} />);
    await user.click(button("Revoir les lots"));
    await user.click(screen.getByRole("checkbox", { name: /Lot 21/ }));
    await user.click(screen.getByRole("checkbox", { name: /Lot 22/ }));
    await user.click(button("Valider les lots"));
    expect(client.saveDceDraft).toHaveBeenLastCalledWith("demo", dossier.id, "r", 0, {
      lots: ["Lot 22 · Ventilation"], decisions: ["keep", "skip", "keep"], confirmed: [0, 1],
    });
  });

  it("reopens the latest receipt when another tab changed the selection on the same deposit", async () => {
    const user = userEvent.setup();
    const initial: Dossier = {
      ...dossier,
      choice: {
        lots: [lot],
        decisions: ["keep", "reference", "skip", "reference"],
        operation: "first",
        receipt: "r1",
        done: [],
        finished: false,
      },
    };
    const latest: Dossier = {
      ...dossier,
      choice: {
        lots: [lot],
        decisions: ["keep", "keep", "skip", "reference"],
        operation: "second",
        receipt: "r2",
        done: [],
        finished: false,
      },
    };
    const listing = vi.spyOn(client, "previewDce").mockResolvedValue({ ids: [dossier.id] });
    const open = vi.spyOn(client, "openDce").mockResolvedValueOnce(initial).mockResolvedValueOnce(latest);
    const apply = vi
      .spyOn(client, "applyDce")
      .mockRejectedValueOnce(new Error("Sélection modifiée"))
      .mockResolvedValueOnce(2);
    try {
      const navigate = vi.fn();
      const props = { projectId: "demo", onReload: vi.fn().mockResolvedValue(null), navigate };
      const { rerender } = render(<DceWorkspace {...props} view="overview" />);
      expect(await screen.findByText("Ajout interrompu")).toBeVisible();
      await user.click(button("Reprendre l’ajout"));
      expect(navigate).toHaveBeenCalledWith("dossier");
      rerender(<DceWorkspace {...props} view="dossier" />);
      await user.click(button("Ajouter la sélection (1)"));
      await screen.findByText("Sélection modifiée");
      await user.click(button("Ajouter la sélection (2)"));
      expect(apply).toHaveBeenLastCalledWith(
        "demo",
        latest,
        { lots: [lot], decisions: latest.choice!.decisions },
        expect.any(Function),
      );
    } finally {
      listing.mockRestore();
      open.mockRestore();
      apply.mockRestore();
    }
  });

  it("keeps the original base name and revision even when a short label is available", () => {
    expect(fileTitle("Niveau_01_Eau_froide_RevB.pdf").title).toBe("Niveau 01 Eau froide");
    expect(fileTitle("Plan_Niveau_02_Eau_froide_RevB.pdf").title).toBe("Plan Niveau 02 Eau froide");
    expect(fileTitle("Plan_R-1_Évacuation_RevB.dwg").title).toBe("Plan R−1 Évacuation");
    expect(fileTitle("Plan-R-1-Évacuation-RevB.dwg").title).toBe("Plan R−1 Évacuation");
    expect(fileTitle(paths[1])).toMatchObject({
      name: "PLB-DET-019_Planning-general_Rev02.txt",
      title: "Planning general",
      folder: "Lot 21 Plomberie",
      suffix: "_Rev02.txt",
    });
    for (const path of [
      ".cache",
      "réseau",
      "lot/Plan.indC.pdf",
      "révision/Été.2026.xlsx",
      "A/PRO-ZZ-DR-A-01234-FIRE STRATEGY - LEVEL 1.pdf",
    ]) {
      const { name, stem, suffix } = fileTitle(path);
      expect(stem + suffix).toBe(name);
      expect(name).toBe(path.split("/").at(-1));
    }
    expect(fileTitle("PRO-ZZ-DR-A-01234-FIRE STRATEGY - LEVEL 1.pdf").title).toBe(
      "Stratégie incendie Niveau 1",
    );
  });
  it("shows a proposed scope, then allows a reversible review without touching the imported files", async () => {
    const user = userEvent.setup(),
      submit = vi.fn();
    render(<Example submit={submit} />);
    expect(screen.getByText("1 pièce à vérifier")).toBeVisible();
    expect(screen.queryByRole("combobox")).toBeNull();
    await user.click(button("Vérifier les lots"));
    await user.click(button("Valider les lots"));
    expect(button("Ajouter la sélection (1)")).toBeDisabled();
    const query = screen.getByRole("searchbox");
    await user.type(query, "019");
    const piece = button(/Planning general.*Nom d’origine/);
    expect(piece.textContent).toContain("PLB-DET-019_Planning-general_Rev02.txt");
    await user.click(piece);
    expect(screen.getByRole("link", { name: /Télécharger l’original/ })).toHaveAttribute(
      "href",
      expect.stringContaining("&index=1"),
    );
    await user.click(button("Sélectionner ce groupe (1)"));
    await user.click(button("Garder pour information"));
    await user.click(button("Vue d’ensemble"));
    expect(screen.getByText("Sélection à ajouter au dossier de travail")).toBeVisible();
    await user.click(button("Revoir la sélection"));
    await user.click(button("Annuler le dernier tri"));
    expect(button("À vérifier 1")).toHaveAttribute("aria-pressed", "true");
    await user.clear(query);
    await user.click(button("Sélectionner la pièce"));
    await user.click(button("Écarter"));
    expect(submit).not.toHaveBeenCalled();
    await user.click(button("Ajouter la sélection (1)"));
    expect(submit).toHaveBeenCalledWith({ lots: [lot], decisions: ["keep", "skip", "skip", "reference"] });
  });
  it("restores the saved choice and never enables copying an unsupported original", async () => {
    const user = userEvent.setup(),
      submit = vi.fn();
    render(
      <Example
        submit={submit}
        source={{
          ...dossier,
          choice: {
            lots: [lot],
            decisions: ["keep", "reference", "skip", "reference"],
            operation: "demo",
            done: [],
            receipt: "r",
            finished: true,
          },
        }}
      />,
    );
    await user.click(button("Revoir la sélection"));
    await user.click(button("Pour information 2"));
    await user.type(screen.getByRole("searchbox"), "maquette");
    expect(within(screen.getByRole("combobox")).getByRole("option", { name: "Retenir" })).toBeDisabled();
    await user.click(button("Sélectionner la pièce"));
    expect(button(/Retenir/)).toBeDisabled();
    await user.click(button("Revoir les lots"));
    const checkbox = screen.getByRole("checkbox", { name: /Lot 21/ });
    expect(checkbox).toBeChecked();
    await user.click(checkbox);
    expect(button("Valider les lots")).toBeDisabled();
    await user.click(checkbox);
    expect(button("Valider les lots")).toBeEnabled();
    await user.click(checkbox);
    await user.click(button("Annuler"));
    await user.click(button("Revoir les lots"));
    expect(screen.getByRole("checkbox", { name: /Lot 21/ })).toBeChecked();
    await user.click(button("Valider les lots"));
    await user.click(button("Ajouter la sélection (1)"));
    expect(submit).toHaveBeenCalledWith({
      lots: [lot],
      decisions: ["keep", "reference", "skip", "reference"],
    });
  });
});
