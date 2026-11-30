import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { pushMock, refreshMock, signOutMock, createSupabaseBrowserClientMock } =
  vi.hoisted(() => ({
    pushMock: vi.fn(),
    refreshMock: vi.fn(),
    signOutMock: vi.fn(),
    createSupabaseBrowserClientMock: vi.fn(),
  }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: pushMock,
    refresh: refreshMock,
  }),
}));

vi.mock("@/lib/supabase/client", () => ({
  createSupabaseBrowserClient: createSupabaseBrowserClientMock,
}));

import { SignOutButton } from "@/components/SignOutButton";
import { TooltipProvider } from "@/components/ui/tooltip";

describe("SignOutButton", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    signOutMock.mockResolvedValue({ error: null });
    createSupabaseBrowserClientMock.mockReturnValue({
      auth: { signOut: signOutMock },
    });
  });

  it("defers Supabase browser client creation until the user clicks sign out", async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider>
        <SignOutButton />
      </TooltipProvider>
    );

    expect(createSupabaseBrowserClientMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Se déconnecter" }));

    await waitFor(() => {
      expect(createSupabaseBrowserClientMock).toHaveBeenCalledTimes(1);
      expect(signOutMock).toHaveBeenCalledTimes(1);
      expect(pushMock).toHaveBeenCalledWith("/login");
      expect(refreshMock).toHaveBeenCalledTimes(1);
    });
  });
});
