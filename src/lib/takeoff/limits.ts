/**
 * Leaf module: numeric limits shared by validation schemas and domain modules.
 * Import-free on purpose (see `enums.ts`).
 */
export const TAKEOFF_COMPARE_MIN_THRESHOLD = 0.5;
export const TAKEOFF_COMPARE_MAX_THRESHOLD = 0.99;
export const TAKEOFF_DPGF_COMPARE_MAX_PAGE_SIZE = 200;
export const TAKEOFF_DPGF_QUANTITY_BATCH_SIZE = 2_000;
export const TAKEOFF_DPGF_REVIEW_PAGES = 5;
export const TAKEOFF_DPGF_REVIEW_BYTES = 3 * 1024 * 1024;
