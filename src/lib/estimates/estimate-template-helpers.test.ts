import { expect, it } from "vitest";
import type { PostgrestError } from "@supabase/supabase-js";
import { throwAssemblyCompositionErrorIfNeeded } from "./estimate-template-helpers";

it.each(["40P01", "40001"])("reports a retryable kit save conflict (%s) and keeps lock details private", (code) => {
  const error = { code, message: "concurrent edit", details: "private" } as PostgrestError;
  expect(() => throwAssemblyCompositionErrorIfNeeded(error)).toThrow(expect.objectContaining({
    status: 409, message: expect.stringMatching(/réessayez/i), details: undefined,
  }));
});
