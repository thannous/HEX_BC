import type { z } from "zod";

/** The answer a model's text holds, or null when it is not one: no JSON, or another shape than was asked. */
export function answerAs<T extends z.ZodType>(schema: T, text: string): z.output<T> | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return schema.safeParse(value).data ?? null;
}
