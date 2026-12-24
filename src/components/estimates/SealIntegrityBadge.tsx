import { Badge, type BadgeProps } from "@/components/ui/badge";

export type SealIntegrityState = "valid" | "invalid" | "unsealed" | "error";

type SealIntegrityBadgeProps = {
  state: SealIntegrityState;
  hashPrefix?: string | null;
};

const BADGE: Record<SealIntegrityState, { label: string; title: string; variant: BadgeProps["variant"] }> = {
  valid: { label: "Scellé", title: "Contenu du devis conforme à son empreinte.", variant: "success" },
  invalid: {
    label: "Intégrité compromise",
    title: "Le contenu du devis ne correspond plus à son empreinte d’intégrité.",
    variant: "danger",
  },
  error: { label: "Vérification indisponible", title: "Intégrité non vérifiée pour le moment.", variant: "warning" },
  unsealed: { label: "Non scellé", title: "Aucune empreinte d’intégrité enregistrée.", variant: "neutral" },
};

/** The seal of an issued version. A draft has none to show: the page leaves the badge out. */
export function SealIntegrityBadge({
  state,
  hashPrefix = null,
}: Readonly<SealIntegrityBadgeProps>) {
  const { label, variant, title: sentence } = BADGE[state];
  const title = state === "valid" && hashPrefix ? `Contenu du devis conforme à son empreinte (${hashPrefix}).` : sentence;

  return (
    <Badge variant={variant} title={title} data-seal-state={state}>
      {label}
      <span className="sr-only">. {title}</span>
    </Badge>
  );
}
