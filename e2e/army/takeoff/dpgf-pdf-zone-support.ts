import { expect } from "e2e";

import { apiRequest, type ArmyUi } from "../critical/fixtures";
import { ZONE_HEADERS, ZONE_PAGE, ZONE_RECT, ZONE_ROWS } from "./dpgf-pdf-zone-fixture";

const exact = { exact: true } as const;
export const approvePdfImport = "Valider les tableaux et lancer l'import";

export async function projectDpgfImports({ browser }: ArmyUi, projectId: string) {
  const reply = await apiRequest<{ data: Array<{ id: string; filename: string; row_count: number }> }>(
    browser, "GET", `/api/imports?project_id=${projectId}`);
  expect(reply.status).toBe(200);
  return reply.body.data;
}

export async function readPdfZone(ui: ArmyUi, method: "text" | "ocr") {
  const { browser, screen } = ui;
  await screen.getByRole("button", "Lire une zone du PDF", exact).click();
  const dialog = screen.getByRole("dialog", "Lire une zone du PDF", exact);
  const originalPage = dialog.getByRole("img", "Page 1 du PDF", exact);
  await expect(originalPage).toBeVisible({ timeout: 30_000 });
  if (method === "ocr") {
    await dialog.getByRole("button", "Page suivante", exact).click();
  } else {
    await dialog.getByLabel("Page du PDF", exact).fill(String(ZONE_PAGE));
    await dialog.getByRole("button", "Afficher la page", exact).click();
  }
  await expect(dialog.getByRole("img", `Page ${ZONE_PAGE} du PDF`, exact)).toBeVisible({ timeout: 30_000 });
  const read = dialog.getByRole("button", "Lire la zone", exact);
  await expect(read).toBeDisabled();

  if (method === "ocr") {
    const selection = dialog.getByTestId("dpgf-zone-selection");
    await selection.scrollIntoView();
    const box = await selection.boundingBox();
    if (!box) throw new Error("Le cadre du PDF n’est pas affiché.");
    const x = (n: number) => box.x + box.width * n / 100;
    const y = (n: number) => box.y + box.height * n / 100;
    await browser.mouse.move(x(ZONE_RECT.left), y(ZONE_RECT.top));
    await browser.mouse.down();
    try {
      await browser.mouse.move(x(ZONE_RECT.right), y(ZONE_RECT.bottom));
    } finally {
      await browser.mouse.up();
    }
  } else {
    await dialog.getByLabel("Gauche (%)", exact).fill(String(ZONE_RECT.left));
    await dialog.getByLabel("Haut (%)", exact).fill(String(ZONE_RECT.top));
    await dialog.getByLabel("Droite (%)", exact).fill(String(ZONE_RECT.right));
    await dialog.getByLabel("Bas (%)", exact).fill(String(ZONE_RECT.bottom));
  }
  await expect(read).toBeEnabled();
  await read.click();
  await expect(dialog.getByText(method === "ocr" ? "Reconnaissance OCR" : "Couche texte du PDF", exact))
    .toBeVisible({ timeout: 90_000 });
  await expect(dialog.getByRole("img", `Extrait original du PDF, page ${ZONE_PAGE}`, exact)).toBeVisible();

  const table = dialog.getByRole("table", "Cellules de la zone", exact);
  const reviewRows = table.getByRole("row");
  await expect(reviewRows).toHaveCount(ZONE_ROWS.length + 1);
  await expect(reviewRows.first().getByRole("textbox")).toHaveCount(ZONE_HEADERS.length);
  const headers = await Promise.all(ZONE_HEADERS.map((_, column) =>
    table.getByRole("textbox", `Nom de la colonne ${column + 1}`, exact).inputValue()));
  const cells = (row: number) => reviewRows.nth(row + 1).getByRole("textbox");
  const rows = await Promise.all(ZONE_ROWS.map(async (_, row) => {
    await expect(cells(row)).toHaveCount(ZONE_HEADERS.length);
    return Promise.all(ZONE_HEADERS.map((_, column) => cells(row).nth(column).inputValue()));
  }));
  // The reading may omit accents or vary narrow spacing. Neither can account for a shifted or invented cell.
  const comparable = (value: string) => value.normalize("NFKD").replace(/\p{M}|\s/gu, "").toLowerCase();
  expect(rows.map(row => row.map(comparable))).toEqual(ZONE_ROWS.map(row => row.map(comparable)));
  return { dialog, table, headers, rows, cells };
}

export async function namePdfColumns(review: Awaited<ReturnType<typeof readPdfZone>>) {
  for (const [column, name] of ZONE_HEADERS.entries()) {
    if (review.headers[column] !== name) {
      await review.table.getByRole("textbox", `Nom de la colonne ${column + 1}`, exact).fill(name);
    }
  }
}
