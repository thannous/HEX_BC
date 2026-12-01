import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { registerAssistantOpener } from "@/lib/assistant/assistant-opener";

import { useCommandPalette } from "./useCommandPalette";

vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard", useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/auth/user-context", () => ({ useUserContext: () => ({ profile: { tenant_role: "member" } }) }));
vi.mock("@/hooks/useUiMode", () => ({ useUiMode: () => ({ isExpert: true }) }));
vi.mock("@/hooks/useTakeoffEnabled", () => ({ useTakeoffEnabled: () => ({ status: "ready", enabled: false }) }));

const assistantItem = (result: { current: ReturnType<typeof useCommandPalette> }) =>
  result.current.flatItems.find((item) => item.label === "Ouvrir l’assistant");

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
