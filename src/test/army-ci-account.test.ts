import { expect, it } from "vitest";
import { createArmyCiAccount } from "../../scripts/tester-army/ci-account";

it("keeps the runner's eight-character credential fragments disjoint from exported UUIDs", () => {
  const account = createArmyCiAccount();
  expect(account.email).toMatch(/^army-ci-.+@example\.test$/);
  expect(account.password.length).toBeGreaterThanOrEqual(36);
  for (const value of [account.email, account.password]) {
    expect(/[0-9a-f-]{8}/i.test(value)).toBe(false);
  }
  const next = createArmyCiAccount();
  expect(next.email === account.email).toBe(false);
  expect(next.password === account.password).toBe(false);
});
