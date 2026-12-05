/**
 * The rule of register tables for their columns: a column is there to tell rows apart. Read over the whole list, never
 * the rows of the page in view, a column whose every cell would be empty says nothing, and one whose every cell would
 * say again what the line above the table already says only repeats it: neither is shown. A mixed list keeps it.
 */

const blank = (value: unknown) => value === null || value === undefined || value === "";

/** The one value every row holds; undefined when the rows differ, or when there is none. */
export function sharedRegisterValue<T>(values: Iterable<T>): T | undefined {
  const distinct = new Set(values);
  return distinct.size === 1 ? [...distinct][0] : undefined;
}

/**
 * Whether a column of the whole list's `values` tells its rows apart. `saidAbove`: whether a value every row shares is
 * already said by the line above the table.
 */
export function registerColumnTells<T>(values: readonly T[], saidAbove: (shared: T) => boolean = () => false) {
  if (values.every(blank)) return false;
  const shared = sharedRegisterValue(values);
  return shared === undefined || !saidAbove(shared);
}
