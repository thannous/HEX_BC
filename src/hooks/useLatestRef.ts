import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * Ref holding the value of the last commit, so a callback that never changes
 * identity still reads current props and state.
 */
export function useLatestRef<T>(value: T): RefObject<T> {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  }, [value]);
  return ref;
}
