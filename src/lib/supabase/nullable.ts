/**
 * Sends a null that the database accepts and the generated types refuse: they never say that a function's argument
 * may be null (Postgres does not record it), nor that a trigger fills a required column. The rest of the value stays
 * checked. Never send `undefined` instead: an argument left out takes its SQL default.
 */
export function nullable<Value extends string | number>(value: Value | null): Value {
  return value as Value;
}
