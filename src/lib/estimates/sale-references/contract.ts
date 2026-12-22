import type { SaleReference } from "../review/sales-history";

export type SaleSession = {
  projectId: string;
  versionId: string;
  token: string;
  owner: { userId: string; tenantId: string };
};
export type SaleQuery = SaleSession & { subjectId: string };
export const statusLabels = { accepted: "Accepté", sent: "Envoyé", internal: "Interne" };
export type SaleStatus = keyof typeof statusLabels;
export type SaleRecord = {
  id: string;
  project: string;
  date: string;
  cents: number;
  quantity: number;
  status: SaleStatus;
  unit: string;
  source: string;
  note: string;
  comparable: boolean;
  visibility: "personal" | "company" | "snapshot";
  link?: string;
};
export type PastSale = SaleReference & { status: "sent" | "accepted" };
export type ReferenceList = {
  rows: SaleRecord[];
  partial: boolean;
  canRecord: boolean;
  subjectKey: string;
  quantity: number;
  currency: string;
};
export function newestFirst(rows: SaleRecord[]) {
  // Stable for sales on the same day. Manual entries arrive in creation order, newest first.
  return rows.toSorted((a, b) => b.date.localeCompare(a.date));
}
