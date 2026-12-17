import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { TODAY_LABOR_ROLE } from "@/test/fixtures/sent-estimate";
import { LaborRolesManager } from "./LaborRolesManager";

afterEach(cleanup);

function setup(rate: number, isActive = rate > 0) {
  const role = { ...TODAY_LABOR_ROLE, hourly_rate_cents: rate, is_active: isActive };
  const onUpdate = vi.fn().mockResolvedValue(undefined);
  render(<LaborRolesManager roles={[role]} isSaving={false} error={null} onCreate={vi.fn()} onUpdate={onUpdate} />);
  return { user: userEvent.setup(), checkbox: screen.getByRole("checkbox"), onUpdate };
}

it("deactivates a role when its rate is reset to zero", async () => {
  const { user, checkbox, onUpdate } = setup(1000);
  const input = screen.getByLabelText(/Taux horaire du rôle/);
  await user.clear(input);
  await user.type(input, "0,00");
  await user.tab();
  expect(checkbox).not.toBeChecked();
  expect(onUpdate).toHaveBeenCalledWith(TODAY_LABOR_ROLE.id, { hourly_rate_cents: 0, is_active: false });
});

it("unchecks even a legacy active role at zero and prevents activation until priced", async () => {
  const { user, checkbox, onUpdate } = setup(0, true);
  expect(checkbox).not.toBeChecked();
  expect(checkbox).toBeDisabled();
  await user.click(checkbox);
  expect(onUpdate).not.toHaveBeenCalled();
});

it("allows activation of a priced role without resubmitting the hourly rate", async () => {
  const { user, checkbox, onUpdate } = setup(1200, false);
  expect(checkbox).not.toBeChecked();
  await user.click(checkbox);
  await user.tab();
  // The mock leaves the role unchanged, just like a rejected request.
  expect(checkbox).not.toBeChecked();
  expect(onUpdate).toHaveBeenCalledWith(TODAY_LABOR_ROLE.id, { is_active: true });
});
