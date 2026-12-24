import { useState } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FilePicker } from "@/components/ui/file-picker";

afterEach(cleanup);

function Harness({ onFile }: { onFile: (file: File | null) => void }) {
  const [file, setFile] = useState<File | null>(null);
  return (
    <>
      <label htmlFor="price-file">Fichier des prix</label>
      <p id="price-help">Une ligne par prix.</p>
      <FilePicker id="price-file" accept=".csv" hint="CSV, 10 Mo maximum" aria-describedby="price-help" file={file}
        onFile={(next) => { setFile(next); onFile(next); }} />
      <button type="button" onClick={() => setFile(null)}>Vider</button>
    </>
  );
}

describe("FilePicker", () => {
  it("shows the file chosen with its size, and takes the same file again once it was put aside", async () => {
    const user = userEvent.setup({ delay: null });
    const onFile = vi.fn();
    render(<Harness onFile={onFile} />);
    const input = screen.getByLabelText<HTMLInputElement>("Fichier des prix");
    const file = new File(["x".repeat(1536)], "prix.csv", { type: "text/csv" });

    expect(screen.getByText("Choisir un fichier")).toBeVisible();
    await user.upload(input, file);
    expect(onFile).toHaveBeenLastCalledWith(file);
    expect(screen.getByText(/prix\.csv/)).toHaveTextContent("prix.csv · 1,5 Ko");

    await user.click(screen.getByRole("button", { name: "Vider" }));
    expect(screen.queryByText(/prix\.csv/)).not.toBeInTheDocument();
    expect(input.files).toHaveLength(0);
  });

  it("releases a file the screen refuses, so the same file can be chosen again once corrected", async () => {
    const user = userEvent.setup({ delay: null });
    const onFile = vi.fn(() => false as const);
    render(<><label htmlFor="plan">Plan</label><FilePicker id="plan" file={{ name: "retenu.csv" }} onFile={onFile} /></>);
    const input = screen.getByLabelText<HTMLInputElement>("Plan");
    const refused = new File(["x"], "refuse.csv", { type: "text/csv" });
    await user.upload(input, refused);
    expect(input.files).toHaveLength(0);
    expect(screen.getByText("retenu.csv")).toBeVisible();
    await user.upload(input, refused);
    expect(onFile).toHaveBeenCalledTimes(2);
  });

  it("leaves the native field reachable by keyboard and described by its own hint and the screen's", async () => {
    const user = userEvent.setup({ delay: null });
    render(<Harness onFile={vi.fn()} />);
    await user.tab();
    const input = screen.getByLabelText("Fichier des prix");
    expect(input).toHaveFocus();
    expect(input).toHaveAccessibleDescription("Une ligne par prix. CSV, 10 Mo maximum");
  });
});
