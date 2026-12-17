"use client";

/** Keep grid focus handling from replacing the trigger during its first click.
 * Return a native button so Popover can attach its ref and interaction props.
 */
export function renderLineDetailsTrigger(title: string, marker?: string | null) {
  return <button className="estimate-line-more__trigger" type="button"
    aria-label={`Details de la ligne ${title || "sans titre"}`} title={marker ? "Voir les paramètres de calcul masqués" : "Détails de la ligne"}
    style={marker ? { width: "auto", minWidth: "22px", paddingInline: "6px", color: "var(--warning)", fontWeight: 600, whiteSpace: "nowrap" } : undefined}
    data-testid="estimate-line-more-trigger"
    onMouseDown={event => event.stopPropagation()} onFocus={event => event.stopPropagation()}>
    {marker ?? "…"}
  </button>;
}
