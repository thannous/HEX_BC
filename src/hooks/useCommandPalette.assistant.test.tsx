import { act, render, renderHook, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { registerAssistantOpener } from "@/lib/assistant/assistant-opener";

import { assignmentCommands, useCommandPalette } from "./useCommandPalette";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard", useRouter: () => ({ push }) }));
vi.mock("@/lib/auth/user-context", () => ({ useUserContext: () => ({ profile: { tenant_role: "member" } }) }));
vi.mock("@/hooks/useUiMode", () => ({ useUiMode: () => ({ isExpert: true }) }));
vi.mock("@/hooks/useTakeoffEnabled", () => ({ useTakeoffEnabled: () => ({ status: "ready", enabled: false }) }));

const assistantItem = (result: { current: ReturnType<typeof useCommandPalette> }) =>
  result.current.flatItems.find((item) => item.label === "Ouvrir l’assistant");

it("opens the mounted assignment options and otherwise navigates to the anchor", () => {
  const { result } = renderHook(() => useCommandPalette());
  const path = "/dashboard/affaires/00000000-0000-4000-8000-000000000001";
  const item = assignmentCommands(path, "admin")[0];
  const open = vi.fn();
  const view = render(<button id="affectation" onClick={open}>Responsable</button>);
  act(() => result.current.execute(item));
  expect(open).toHaveBeenCalledOnce();
  expect(push).not.toHaveBeenCalled();
  screen.getByRole("button").setAttribute("aria-expanded", "true");
  act(() => result.current.execute(item));
  expect(open).toHaveBeenCalledOnce();
  view.unmount();
  act(() => result.current.execute(item));
  expect(push).toHaveBeenCalledWith(path + "#affectation");
});

it("offers « Ouvrir l’assistant » only while the chatbox can open, and runs the dock's own function", () => {
  const { result } = renderHook(() => useCommandPalette());
  expect(assistantItem(result)).toBeUndefined();

  const open = vi.fn();
  let unregister = () => {};
  act(() => { unregister = registerAssistantOpener(open); });
  const item = assistantItem(result);
  expect(item?.group).toBe("actions");
  act(() => result.current.execute(item!));
  expect(open).toHaveBeenCalledTimes(1);

  act(() => unregister());
  expect(assistantItem(result)).toBeUndefined();
});
