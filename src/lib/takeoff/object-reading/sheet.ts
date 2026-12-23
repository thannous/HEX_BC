/** What « Compter les objets » opens on. */
export type ObjectSheet = {
  planFileId: string;
  name: string;
  pageCount: number | null;
  projectName: string;
  /** Whether the member may keep the book, launch and publish; the others follow. */
  canWrite: boolean;
  /** Where its bytes were recorded; null: no analysis nor hand measure opened this plan yet, so nothing can be read. */
  plan: { jobId: string; key: string; sha256: string } | null;
};
