import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import LoginForm from "@/app/login/login-form";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/supabase/client", () => ({
  createSupabaseBrowserClient: () => ({ auth: { signInWithPassword: async () => ({ error: null }) } }),
}));
vi.mock("@/app/login/local-sign-in", () => ({ signInAsLocalAccount: async () => true }));

afterEach(() => { window.history.replaceState(null, "", "/"); router.push.mockClear(); });

async function signInFrom(address: string, method: "password" | "local") {
  window.history.replaceState(null, "", address);
  const user = userEvent.setup();
  const { unmount } = render(<LoginForm showLocalAccounts />);
  if (method === "local") await user.click(screen.getAllByRole("button", { name: /admin/i })[0]);
  else {
    await user.type(screen.getByLabelText("Email"), "membre@example.test");
    await user.type(screen.getByLabelText("Mot de passe"), "fictif");
    await user.click(screen.getByRole("button", { name: "Se connecter" }));
  }
  await waitFor(() => expect(router.push).toHaveBeenCalledOnce());
  unmount();
  return router.push.mock.calls[0][0];
}

it.each(["password", "local"] as const)("opens the page asked before signing in (%s)", async (method) => {
  const asked = "/dashboard/estimates/assemblies?statut=a-valider";
  expect(await signInFrom(`/login?next=${encodeURIComponent(asked)}`, method)).toBe(asked);
});

it("opens the dashboard when no page was asked, or one outside it", async () => {
  expect(await signInFrom("/login", "password")).toBe("/dashboard");
  router.push.mockClear();
  expect(await signInFrom("/login?next=%2F%2Fevil.invalid", "password")).toBe("/dashboard");
});
