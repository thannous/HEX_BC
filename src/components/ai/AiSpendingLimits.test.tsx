import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { aiAccessApi } from "@/components/ai/ai-access-api";
import { AiSpendingLimits } from "@/components/ai/AiSpendingLimits";
import { DEFAULT_AI_CEILINGS } from "@/lib/ai/request-ceilings";

afterEach(() => vi.restoreAllMocks());

const empty = { status: "empty", placeLabel: "Sur ce Mac", offerId: "initial" } as const;

it("previews the converted amount and saves only a valid set of six personal ceilings", async () => {
  const ceilings = { ...DEFAULT_AI_CEILINGS, assistantMessage: 250 };
  const save = vi.spyOn(aiAccessApi, "saveCeilings").mockResolvedValue({ ...empty, ceilings, offerId: "updated" });
  const onSaved = vi.fn();
  render(<AiSpendingLimits state={empty} onSaved={onSaved} />);
  expect(screen.getAllByDisplayValue("5,00")).toHaveLength(6);
  expect(screen.queryByText(/^Soit/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Rétablir 5 € partout" })).toBeNull();
  const input = screen.getByLabelText("Message de l’assistant");
  const submit = screen.getByRole("button", { name: "Enregistrer les plafonds" });
  fireEvent.change(input, { target: { value: "2,501" } });
  expect(submit).toBeDisabled();
  fireEvent.change(input, { target: { value: "2,50" } });
  expect(input).toHaveAccessibleDescription("Soit 2,70 $ US");
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(submit);
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ ...empty, ceilings, offerId: "updated" }));
  expect(save).toHaveBeenCalledExactlyOnceWith(ceilings, "initial");
});

it("does not overwrite a newer limit when the profile refreshes during editing", async () => {
  const save = vi.spyOn(aiAccessApi, "saveCeilings").mockRejectedValue(new Error("Rechargez la page."));
  const onSaved = vi.fn();
  const { rerender } = render(<AiSpendingLimits state={empty} onSaved={onSaved} />);
  fireEvent.change(screen.getByLabelText("Lot de pièces"), { target: { value: "3" } });
  rerender(<AiSpendingLimits state={{ ...empty, offerId: "new", ceilings: { ...DEFAULT_AI_CEILINGS, lab: 100 } }} onSaved={onSaved} />);
  fireEvent.click(screen.getByRole("button", { name: "Enregistrer les plafonds" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Rechargez la page.");
  expect(save).toHaveBeenCalledExactlyOnceWith({ ...DEFAULT_AI_CEILINGS, documentBatch: 300 }, "initial");
  expect(onSaved).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
  expect(screen.getByLabelText("Essai du laboratoire")).toHaveValue("1,00");
});
