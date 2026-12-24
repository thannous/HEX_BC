import { PageSkeleton } from "@/components/layout/page-skeleton";

export default function Loading() {
  return <PageSkeleton variant="dashboard" label="Chargement des données financières…" />;
}
