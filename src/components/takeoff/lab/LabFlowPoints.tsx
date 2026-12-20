import { Disclosure } from "@/components/ui/disclosure";
import type { FlowDirection, FlowReading } from "@/lib/takeoff/lab/contracts";
import { formatRatio } from "./lab-api";

const directions: Record<FlowDirection, string> = {
  arrivee_haute: "Arrivée du haut", arrivee_basse: "Arrivée du bas", depart_haut: "Départ vers le haut",
  depart_bas: "Départ vers le bas", traversee_descendante: "Traversée descendante", traversee_montante: "Traversée montante",
};

export function LabFlowPoints({ reading }: { reading?: FlowReading }) {
  if (!reading) return null;
  const { status, points, level } = reading;
  if (status === "unsupported") return null;
  const warning = status === "limit" ? "Trop de tracés pour isoler les verticales."
    : status === "no_legend" ? "Sens des flèches non confirmé par la légende."
      : !points.length ? "Aucune verticale identifiée. Vérifiez le dessin." : null;
  return (
    <Disclosure label="Verticales à vérifier" count={points.length || undefined} contentClassName="text-xs">
      {reading.vector_overlay && <p className="my-2 text-muted-foreground">Seuls les tracés superposés à l’image sont lus.</p>}
      {level && <p className="my-2 typo-data">{level.label} · niveau {level.finish} à {formatRatio(level.altitude_m)} m {level.datum}</p>}
      {warning ? <p className="my-2 text-muted-foreground">{warning}</p> : (
        <>
          <p className="my-2 text-muted-foreground">
            Une arrivée peut indiquer un raccordement. Vérifiez le réseau, le diamètre et la hauteur sur les feuilles voisines.
            Une traversée correspond à un seul repère.
          </p>
          <ul className="m-0 grid list-none gap-2 p-0">
            {points.map((point, index) => (
              <li key={index} className="grid gap-1">
                <span className="typo-data">
                  <span className="mr-1 inline-block size-2 rounded-full border border-border-subtle" style={{ backgroundColor: point.color }} />
                  {directions[point.direction]}
                  {point.nearby_network && ` · ${point.nearby_network} ${point.nearby_size ?? ""} à proximité`}
                </span>
                <span className="text-muted-foreground">{formatRatio(point.x_pct)} % de la gauche et {formatRatio(point.y_pct)} % du haut</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Disclosure>
  );
}
