import { Button } from "@/components/ui/button";

type RegisterPaginationProps = {
  cursor: string | null;
  nextCursor: string | null;
  isFilterPending: boolean;
  onApplyCursor: (cursor: string | null) => void;
};

/** Where the view is in the register, and the way to its other slices: part of the card's foot. */
export function RegisterPagination({
  cursor,
  nextCursor,
  isFilterPending,
  onApplyCursor,
}: Readonly<RegisterPaginationProps>) {
  return (
    <div className="flex min-w-0 flex-[1_1_24rem] flex-wrap items-center justify-end gap-x-4 gap-y-2">
      <p className="m-0 min-w-0 flex-[1_1_16rem] text-sm text-muted-foreground">
        {cursor ? "Vue paginée sur une tranche du registre. " : "Début du registre pour cette vue. "}
        {nextCursor
          ? "D'autres points sont disponibles. Chargez la suite pour poursuivre la revue."
          : "Vous êtes sur la dernière tranche disponible pour ces filtres."}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="lg" className="px-4 text-sm" disabled={!cursor || isFilterPending}
          onClick={() => onApplyCursor(null)}>
          Revenir au début
        </Button>
        <Button variant="outline" size="lg" className="px-4 text-sm" disabled={!nextCursor || isFilterPending}
          onClick={() => onApplyCursor(nextCursor)}>
          Charger les points suivants
        </Button>
      </div>
    </div>
  );
}
