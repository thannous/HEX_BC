import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";

import { ToastProvider, useToast } from "@/components/feedback/toast-provider";

// Three notices show at once. Way it could mislead: a fourth takes the place of the oldest, which the member had
// not finished reading.

function Trigger() {
  const toast = useToast();
  return <button type="button" onClick={() => {
    for (const title of ["Premier", "Deuxième", "Troisième", "Quatrième"]) toast.info({ title, durationMs: 60_000 });
  }}>Notifier</button>;
}

const shown = () => screen.queryAllByText(/^(Premier|Deuxième|Troisième|Quatrième)$/).map((title) => title.textContent);

it("keeps a fourth notice waiting until one of the three shown leaves", async () => {
  const user = userEvent.setup();
  render(<ToastProvider><Trigger /></ToastProvider>);
  await user.click(screen.getByRole("button", { name: "Notifier" }));
  await waitFor(() => expect(shown().sort()).toEqual(["Deuxième", "Premier", "Troisième"]));

  const first = screen.getByText("Premier").closest<HTMLElement>("[data-slot=toast]")!;
  await user.click(within(first).getByRole("button", { name: "Fermer la notification" }));

  await waitFor(() => expect(shown().sort()).toEqual(["Deuxième", "Quatrième", "Troisième"]));
});
