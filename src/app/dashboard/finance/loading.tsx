import { PageSkeleton } from "@/components/layout/page-skeleton";

export default function Loading() {
  return <PageSkeleton variant="list" label="Chargement des données financières…" />;
}
