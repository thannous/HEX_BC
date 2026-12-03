/**
 * Size limits of a supplier base workbook, without zod: the upload form loads this module, and
 * supplier-base-contract.ts builds its schemas on it and re-exports it.
 */

export const SUPPLIER_BASE_MAX_FILE_BYTES = 4 * 1024 * 1024;
export const SUPPLIER_BASE_MAX_PREVIEW_BYTES = 4 * 1024 * 1024;
export const SUPPLIER_BASE_FILE_TOO_LARGE = "Choisissez un classeur Excel de 4 Mo au plus.";
