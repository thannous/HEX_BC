import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { FrameControl } from "@/components/plan-traces/PlanNavigation";
import type { ComparisonPdf } from "@/components/affaires/PlanRevisionComparison";
import StudyPlans from "./StudyPlans";

vi.mock("@/components/affaires/PlanRevisionComparison", async () => {
  const { useImperativeHandle } = await import("react");
  return { PlanPdfSingle({ pdf, page, framing, onPage }: {
    pdf: ComparisonPdf; page: number; framing: FrameControl; onPage(n: number): void;
  }) {
    useImperativeHandle(framing.capture, () => () => ({ zoom: page + 1, x: 0.6, y: 0.35 }));
    return <label>{pdf.label}
      <input aria-label={pdf.label} type="number" value={page} onChange={e => onPage(Number(e.target.value))} />
      <span>{pdf.label} · page {page} · zoom {framing.view?.zoom ?? 1}</span>
    </label>;
  } };
});
const file = { id: "fichier", setId: "jeu", hash: "indice-A", name: "Plan", pages: [1, 2], count: 3 };
const props = { rows: [], scope: "essai", lineId: "", plans: [file], choose: vi.fn() };
afterEach(() => { cleanup(); localStorage.clear(); });

it("rouvre deux pages et cadrages indépendants du même PDF, sans les réappliquer sur une révision différente", () => {
  render(<StudyPlans {...props} />);
  fireEvent.change(screen.getByLabelText(/Type de cote · A/), { target: { value: "DN" } });
  fireEvent.change(screen.getByLabelText(/Type de cote · B/), { target: { value: "Ø extérieur" } });
  expect(screen.getByText(/Grandeurs différentes/)).toBeVisible();
  fireEvent.click(screen.getByText("Mémoriser les deux vues"));
  expect(screen.getByRole("status")).toHaveTextContent("enregistrés sur cet appareil");
  cleanup();
  render(<StudyPlans {...props} />);
  expect(screen.getByText(/page 1 · zoom 2/)).toBeVisible();
  expect(screen.getByText(/page 2 · zoom 3/)).toBeVisible();
  cleanup();
  render(<StudyPlans {...props} plans={[{ ...file, hash: "indice-B" }]} />);
  expect(screen.getByText(/Une pièce a changé/)).toBeVisible();
  expect(screen.queryByText(/page 2 · zoom 3/)).toBeNull();
});

it("refuse de conserver une conclusion sans motif ou une page hors de la sélection confirmée", () => {
  render(<StudyPlans {...props} />);
  fireEvent.change(screen.getByLabelText("Conclusion"), { target: { value: "Concordant" } });
  fireEvent.click(screen.getByText("Mémoriser les deux vues"));
  expect(screen.getByRole("status")).toHaveTextContent("Renseignez les deux repères");
  fireEvent.change(screen.getByLabelText("B · Recoupement · Plan"), { target: { value: "3" } });
  fireEvent.click(screen.getByText("Mémoriser les deux vues"));
  expect(screen.getByText(/Page hors sélection/)).toBeVisible();
  expect(localStorage.length).toBe(0);
});
