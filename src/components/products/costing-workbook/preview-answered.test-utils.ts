import { screen, waitFor } from "@testing-library/react";
import { expect } from "vitest";

/**
 * The preview of the latest change has reached the screen of the workbook import. Until then the screen takes neither
 * a file, nor another sheet or tab, nor an import, nor an analysis, and a gesture sent on a disabled control does
 * nothing and says nothing. A request seen leaving does not say its answer came: wait for this before such a gesture.
 */
export async function previewAnswered() {
  await waitFor(() => expect(screen.getByLabelText("Fichier Excel")).toBeEnabled());
}
