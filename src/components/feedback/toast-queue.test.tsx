import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";

import { ToastProvider, useToast } from "@/components/feedback/toast-provider";

// Three notices show at once. Ways it could mislead: a fourth takes the place of the oldest, which the member had
// not finished reading; of two notices waiting, the later one shows first.

function Trigger() {
  const toast = useToast();
  return <button type="button" onClick={() => {
    for (const title of ["Premier", "Deuxième", "Troisième", "Quatrième", "Cinquième"]) toast.info({ title, durationMs: 60_000 });
  }}>Notifier</button>;
}

const shown = () => screen.queryAllByText(/^(Premier|Deuxième|Troisième|Quatrième|Cinquième)$/).map((title) => title.textContent);

it("keeps later notices waiting until one of the three shown leaves, then shows them in their order", async () => {
  const user = userEvent.setup();
  render(<ToastProvider><Trigger /></ToastProvider>);
  await user.click(screen.getByRole("button", { name: "Notifier" }));
  await waitFor(() => expect(shown().sort()).toEqual(["Deuxième", "Premier", "Troisième"]));

  const first = screen.getByText("Premier").closest<HTMLElement>("[data-slot=toast]")!;
  await user.click(within(first).getByRole("button", { name: "Fermer la notification" }));

  await waitFor(() => expect(shown().sort()).toEqual(["Deuxième", "Quatrième", "Troisième"]));
});
