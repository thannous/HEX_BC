import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { InfoPopover } from "@/components/ui/info-popover";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { parseEuroToCents } from "@/lib/money";
import { parseQuantity } from "@/lib/numeric-input/parsers";
import { cn } from "@/lib/utils";
import { muted, num } from "./shared";

// FIBEN 2025, NAF 43, quartiles by legal entity. Keep the denominator next to
// each calculation: neither the period nor the base matches the job margin.
const ratios = [
  {
    title: "Délai clients net",
    a: "Créances nettes des avances reçues (€)",
    b: "CA TTC annuel (€)",
    unit: "j",
    quartiles: [37.4, 61, 87.1],
    kind: "days",
  },
  {
    title: "Délai fournisseurs net",
    a: "Dettes nettes des avances versées (€)",
    b: "Achats et charges externes hors crédit-bail (€)",
    unit: "j",
    quartiles: [35.7, 51, 71.6],
    kind: "days",
  },
  {
    title: "BFR d'exploitation",
    a: "BFR à la clôture (€)",
    b: "CA HT annuel (€)",
    unit: "j",
    quartiles: [1.8, 24.9, 50.3],
    kind: "days",
  },
  {
    title: "Évolution du chiffre d'affaires",
    a: "CA HT annuel (€)",
    b: "CA HT de l'exercice précédent (€)",
    unit: "%",
    quartiles: [-9.9, 0.4, 11.7],
    kind: "growth",
  },
  {
    title: "Valeur ajoutée par permanent",
    a: "VA avant reclassement du personnel extérieur (€)",
    b: "Effectif permanent moyen",
    unit: "k€",
    quartiles: [56.4, 71.5, 93.5],
    kind: "staff",
  },
  {
    title: "Taux de marge sur valeur ajoutée",
    a: "Excédent brut d'exploitation (€)",
    b: "Valeur ajoutée retraitée (€)",
    unit: "%",
    quartiles: [10, 19, 30.4],
    kind: "percent",
  },
  {
    title: "Excédent brut global sur ventes",
    a: "Excédent brut global (€)",
    b: "CA HT annuel (€)",
    unit: "%",
    quartiles: [4, 7.6, 12.7],
    kind: "percent",
  },
] as const;

function Comparison({ ratio: r }: { ratio: (typeof ratios)[number] }) {
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const a = parseEuroToCents(first);
  const b = r.kind === "staff" ? parseQuantity(second) : parseEuroToCents(second);
  const base = a !== null && b !== null && b > 0 && (r.kind !== "growth" || a >= 0) ? a / b : null;
  const scale = r.kind === "days" ? 360 : r.kind === "staff" ? 1 / 100000 : 100;
  const value = base === null ? null : (base - (r.kind === "growth" ? 1 : 0)) * scale;
  const formula = {
    days: "Premier montant ÷ second montant × 360 jours.",
    growth: "(CA de l'exercice ÷ CA précédent − 1) × 100.",
    staff: "Valeur ajoutée en euros ÷ effectif moyen ÷ 1 000.",
    percent: "Premier montant ÷ second montant × 100.",
  };
  return (
    <>
      <dl className="my-1 grid grid-cols-3 gap-4 border-y border-border py-4">
        {["1er quartile", "Médiane", "3e quartile"].map((label, i) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-1 text-lg font-medium tabular-nums">
              {num(r.quartiles[i], 1)} {r.unit}
            </dd>
          </div>
        ))}
      </dl>
      <p className={cn(muted, "flex items-center gap-1")}>
        La moitié des entreprises se situe entre ces deux quartiles.
        <InfoPopover size="sm" label="Aide : lire les repères" title="Lire les repères">
          Délais : encours en jours d&apos;activité. La marge sur valeur ajoutée n&apos;est pas celle d&apos;un chantier.
        </InfoPopover>
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="grid content-between gap-2">
          {r.a}
          <Input inputMode="decimal" autoComplete="off" value={first} onChange={(e) => setFirst(e.target.value)} />
        </label>
        <label className="grid content-between gap-2">
          {r.b}
          <Input
            inputMode="decimal"
            autoComplete="off"
            value={second}
            onChange={(e) => setSecond(e.target.value)}
          />
        </label>
      </div>
      <div className="space-y-1 rounded-control bg-muted p-4 text-sm">
        <p className="font-medium tabular-nums" role="status">
          {value === null
            ? first && second
              ? "Vérifiez les valeurs. Le dénominateur doit être positif."
              : "Rien n'est enregistré."
            : "Votre ratio - " + num(value, 1) + " " + r.unit}
        </p>
        <p className="text-muted-foreground">{formula[r.kind]}</p>
      </div>
    </>
  );
}

export function Benchmarks() {
  const [index, setIndex] = useState(0);
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="link" />}>Repères du secteur</DialogTrigger>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>Repères du secteur</DialogTitle>
          <DialogDescription>
            Construction spécialisée, France, comptes 2025. Valeurs indicatives, variables selon le métier et la
            taille.
          </DialogDescription>
        </DialogHeader>
        <NativeSelect
          aria-label="Indicateur sectoriel"
          value={index}
          onChange={(e) => setIndex(Number(e.target.value))}
        >
          {ratios.map((r, i) => (
            <option key={r.kind + r.title} value={i}>
              {r.title}
            </option>
          ))}
        </NativeSelect>
        <Comparison key={index} ratio={ratios[index]} />
        <a
          href="https://www.banque-france.fr/system/files/2026-12/fascicule-sectoriel-construction-special-43-2025.pdf#page=3"
          target="_blank"
          rel="noopener noreferrer"
          className="text-sm text-primary underline underline-offset-4"
        >
          Banque de France - FIBEN 2025, division 43
        </a>
      </DialogContent>
    </Dialog>
  );
}
