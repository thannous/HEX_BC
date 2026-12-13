import { z } from "zod";

// Shared by the URL helpers and the full item table contract.
export const ITEM_TABLE_PAGE_SIZES = [25, 50, 100] as const;
export const itemTableSectionTitleSchema = z.string().min(1).max(4000);
export const itemTableGapSchema = z.literal("review");
