import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { previewCreationCode } from "@/app/dashboard/admin/nomenclature/actions";
import { CreationCode } from "./CreationCode";

vi.mock("@/app/dashboard/admin/nomenclature/actions", () => ({
  previewCreationCode: vi.fn().mockResolvedValue({ code: "PORT", automatic: true }),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("keeps oversized names and references out of code previews and resumes after correction", async () => {
  vi.useFakeTimers();
  const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(500); });
  const novel = "La gare du port. ".repeat(6000);
  const view = render(<CreationCode kind="supplier" name={novel} />);
  await settle();
  view.rerender(<CreationCode kind="project" name="Port" reference={novel} />);
  await settle();
  expect(previewCreationCode).not.toHaveBeenCalled();
  view.rerender(<CreationCode kind="project" name="Port" reference="P-1" />);
  await settle();
  expect(screen.getByText("PORT")).toBeVisible();
});
