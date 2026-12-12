// @vitest-environment jsdom
import { act, render } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { prepareItemDetailScreen, TakeoffItemDetailScreen } from "./ItemDetailScreenEntry";

vi.mock("next/dynamic", () => ({
  default: () => function Deferred() { return <p>Différé</p>; },
}));
const state = vi.hoisted(() => ({ fail: false }));
vi.mock("./TakeoffItemDetailScreen", () => ({
  get TakeoffItemDetailScreen() {
    if (state.fail) throw new Error("Échec du chargement");
    return function Ready({ viewerKey }: { viewerKey: string }) { return <p>{viewerKey}</p>; };
  },
}));

it("uses the prepared code on the next visit without replacing an open screen or keeping the first viewer", async () => {
  const opening = render(<TakeoffItemDetailScreen projectId="one" viewerKey="alice" />);
  expect(opening.container.textContent).toBe("Différé");
  state.fail = true;
  const failed = prepareItemDetailScreen();
  const fallback = render(<TakeoffItemDetailScreen projectId="one" viewerKey="alice" />);
  await act(async () => { await expect(failed).rejects.toThrow("Échec du chargement"); });
  expect(fallback.container.textContent).toBe("Différé");
  fallback.unmount();

  state.fail = false;
  const pending = prepareItemDetailScreen();
  expect(prepareItemDetailScreen()).toBe(pending);
  const destination = render(<TakeoffItemDetailScreen projectId="one" viewerKey="alice" />);
  expect(destination.getByRole("status").textContent).toBe("Chargement du poste…");
  destination.rerender(<TakeoffItemDetailScreen projectId="two" viewerKey="bob" />);
  await act(async () => { await pending; });
  expect(destination.container.textContent).toBe("bob");
  destination.unmount();
  opening.rerender(<TakeoffItemDetailScreen projectId="one" viewerKey="alice" />);
  expect(opening.container.textContent).toBe("Différé");
  opening.unmount();

  const visit = render(<TakeoffItemDetailScreen projectId="two" viewerKey="bob" />);
  expect(visit.container.textContent).toBe("bob");
  visit.rerender(<TakeoffItemDetailScreen projectId="two" viewerKey="eve" />);
  expect(visit.container.textContent).toBe("eve");
});
