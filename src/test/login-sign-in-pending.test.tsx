import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import LoginForm from "@/app/login/login-form";
import { signInAsLocalAccount } from "@/app/login/local-sign-in";

const { signInWithPassword } = vi.hoisted(() => ({ signInWithPassword: vi.fn() }));

vi.mock("@/app/login/local-sign-in", () => ({ signInAsLocalAccount: vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({
  createSupabaseBrowserClient: () => ({ auth: { signInWithPassword } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

it("keeps a local sign-in exclusive and restores the buttons if it fails", async () => {
  const signIn = Promise.withResolvers<boolean>();
  vi.mocked(signInAsLocalAccount).mockReturnValue(signIn.promise);
  render(<LoginForm showLocalAccounts />);

  const admin = screen.getByRole("button", { name: "Administrateur" });
  const engineer = screen.getByRole("button", { name: "Ingénieur" });
  const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Se connecter" });
  await act(async () => {
    fireEvent.click(admin);
    fireEvent.click(engineer);
    fireEvent.submit(submit.form!);
  });

  expect(screen.getByRole("status")).toHaveTextContent("Connexion en cours…");
  expect(admin).toHaveAttribute("aria-busy", "true");
  expect(admin).toBeDisabled();
  expect(engineer).toBeDisabled();
  expect(submit).toBeDisabled();
  expect(signInAsLocalAccount).toHaveBeenCalledExactlyOnceWith("admin");
  expect(signInWithPassword).not.toHaveBeenCalled();

  await act(async () => signIn.resolve(false));

  expect(screen.getByRole("alert")).toHaveTextContent("Connexion au compte de test impossible.");
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
  expect(admin).toBeEnabled();
  expect(engineer).toBeEnabled();
  expect(submit).toBeEnabled();
});
