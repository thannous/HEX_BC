/** A value nobody entered: shown « — », read out in words. `label` says which absence it is when « Non renseigné » does not. */
export function NotFilled({ label = "Non renseigné" }: Readonly<{ label?: string }>) {
  return (
    <>
      <span aria-hidden="true" className="text-muted-foreground">—</span>
      <span className="sr-only">{label}</span>
    </>
  );
}
