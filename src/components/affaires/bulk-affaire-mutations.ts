import type { useToast } from "@/components/feedback/toast-provider";
import type { BulkArchiveAffairesResult, BulkDeleteAffairesResult } from "@/lib/affaires/delete-server";

type Toast = Pick<ReturnType<typeof useToast>, "success" | "warning" | "error">;

async function postBulkAction<T>(path: string, projectIds: string[], errorMessage: string): Promise<T> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectIds }),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.ok) throw new Error(body?.error?.message ?? errorMessage);
  return body.data as T;
}

export async function archiveAffaires(projectIds: string[], toast: Toast) {
  const result = await postBulkAction<BulkArchiveAffairesResult>("/api/affaires/bulk-archive", projectIds, "Archivage impossible. Réessayez.");
  if (result.archivedIds.length > 0 && result.failures.length === 0) {
    toast.success({
      title: `${result.archivedIds.length} affaire${result.archivedIds.length > 1 ? "s" : ""} archivée${result.archivedIds.length > 1 ? "s" : ""}`,
    });
  } else if (result.archivedIds.length > 0) {
    toast.warning({
      title: "Archivage partiel",
      description: `${result.archivedIds.length} affaire${result.archivedIds.length > 1 ? "s" : ""} archivée${result.archivedIds.length > 1 ? "s" : ""}, ${result.failures.length} non archivée${result.failures.length > 1 ? "s" : ""}. Les échecs restent sélectionnés.`,
    });
  } else {
    toast.error({
      title: "Aucune affaire archivée",
      description: `${result.failures.length} affaire${result.failures.length > 1 ? "s n'ont" : " n'a"} pas pu être archivée${result.failures.length > 1 ? "s" : ""}.`,
    });
  }
  return result.archivedIds;
}

export async function deleteAffaires(projectIds: string[], toast: Toast) {
  const result = await postBulkAction<BulkDeleteAffairesResult>("/api/affaires/bulk-delete", projectIds, "Suppression impossible. Réessayez.");
  if (result.deletedIds.length > 0 && result.failures.length === 0) {
    toast.success({
      title: `${result.deletedIds.length} affaire${result.deletedIds.length > 1 ? "s" : ""} supprimée${result.deletedIds.length > 1 ? "s" : ""}`,
    });
  } else if (result.deletedIds.length > 0) {
    toast.warning({
      title: "Suppression partielle",
      description: `${result.deletedIds.length} affaire${result.deletedIds.length > 1 ? "s" : ""} supprimée${result.deletedIds.length > 1 ? "s" : ""}, ${result.failures.length} non supprimée${result.failures.length > 1 ? "s" : ""}. Les échecs restent sélectionnés.`,
    });
  } else {
    toast.error({
      title: "Aucune affaire supprimée",
      description: `${result.failures.length} affaire${result.failures.length > 1 ? "s n'ont" : " n'a"} pas pu être supprimée${result.failures.length > 1 ? "s" : ""}.`,
    });
  }
  return result.deletedIds;
}
