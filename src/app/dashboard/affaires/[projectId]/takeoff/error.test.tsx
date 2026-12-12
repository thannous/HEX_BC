import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

import TakeoffError from "./error";

const display = vi.hoisted(() => vi.fn<(props: { retry: () => void }) => null>(() => null));
vi.mock("@/components/layout/error-state", () => ({ RouteError: display }));

afterEach(() => {
  vi.unstubAllGlobals();
  display.mockClear();
});

it.each(["ChunkLoadError", "Error"])("retries %s only on demand", (name) => {
  const reload = vi.fn();
  const retry = vi.fn();
  vi.stubGlobal("window", { location: { reload } });
  renderToStaticMarkup(<TakeoffError error={Object.assign(new Error(), { name })} retry={retry} />);
  expect(reload).not.toHaveBeenCalled();
  expect(retry).not.toHaveBeenCalled();
  display.mock.calls[0][0].retry();
  expect(reload).toHaveBeenCalledTimes(name === "ChunkLoadError" ? 1 : 0);
  expect(retry).toHaveBeenCalledTimes(name === "ChunkLoadError" ? 0 : 1);
});
