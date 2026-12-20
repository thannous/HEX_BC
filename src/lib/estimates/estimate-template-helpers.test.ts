import { expect, it } from "vitest";
import type { PostgrestError } from "@supabase/supabase-js";
import { throwAssemblyCompositionErrorIfNeeded } from "./estimate-template-helpers";

it("reports an interrupted kit save as a retryable conflict and keeps lock details private", () => {
  const error = { code: "40P01", message: "deadlock detected", details: "private" } as PostgrestError;
  expect(() => throwAssemblyCompositionErrorIfNeeded(error)).toThrow(expect.objectContaining({
    status: 409, message: expect.stringMatching(/réessayez/i), details: undefined,
  }));
});
