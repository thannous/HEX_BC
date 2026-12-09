import Link from "next/link";
import { verticalProofLinks, type VerticalLineSource } from "@/lib/takeoff/vertical-line-source";

export function VerticalProofDetails({ proof }: { proof: VerticalLineSource }) {
  const links = verticalProofLinks(proof);
  const source = proof.vertical;
  const marks = source.marks?.filter(mark => mark.counted) ?? [];
  return <div className="space-y-1 text-sm">
    <strong>Liaisons verticales · {source.quantity.toLocaleString("fr-FR")} {source.unit}</strong>
    <p>{source.shaft_number ? `GT ${source.shaft_number} · ` : ""}{source.lines.map(line =>
      [line.nature,line.material,line.diameter].filter(Boolean).join(" ")).join(", ")}</p>
    {marks.length > 0 && <p>{marks.slice(0,8).map(mark=>mark.name).join(", ")} ({marks.length} repères)</p>}
    {proof.reference != null && <p>Référence DPGF · {proof.reference.toLocaleString("fr-FR")} {proof.unit}</p>}
    {proof.plans.map((part,index) => <p key={index}>{part.kind === "historique" ? "Apport historique" : "Apport de plan"} · {part.quantity.toLocaleString("fr-FR")} {part.unit}</p>)}
    <p>Quantité au devis · {proof.quantity.toLocaleString("fr-FR")} {proof.unit}</p>
    <Link className="underline" href={links.poste}>Ouvrir le poste</Link>{" · "}
    <Link className="underline" href={links.rubrique}>Ouvrir la rubrique</Link>
  </div>;
}
