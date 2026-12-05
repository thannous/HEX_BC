import { canWriteEstimateWorkflows, type EstimateTenantRole } from "@/lib/estimates/write-role";

import type { ReadyEstimateEditor } from "./quote-line-detail";

/** A change not saved yet, or a save under way, of a line or of the settings: what a page tool waits for. */
export function editorHasPendingChanges(meta: ReadyEstimateEditor) {
  const { hasPendingChanges, autoSaveStatus } = meta.toolbarProps;
  return hasPendingChanges || autoSaveStatus === "saving" || autoSaveStatus === "pending"
    || meta.drawerProps.hasUnsavedSettings || meta.drawerProps.isSavingSettings;
}

/** Whether this member may change this draft now: a writer, a draft, an affaire still open, no save blocked. */
export function editorIsWritable(meta: ReadyEstimateEditor, role: EstimateTenantRole | null | undefined) {
  return canWriteEstimateWorkflows(role) && meta.editorTableProps.isReadOnly === false && !meta.editorTableProps.projectIsArchived &&
    meta.toolbarProps.status === "draft" && !meta.drawerProps.isSaveBlocked;
}
