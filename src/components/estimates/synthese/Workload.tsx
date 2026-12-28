import { useState } from "react";
import { Minus, Plus } from "lucide-react";
import type { EstimateSynthesis } from "@/lib/estimates/estimate-synthesis";
import { number } from "./Breakdown";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { NativeSelect } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import styles from "./synthesis.module.css";

const effort = ["jours-homme", "semaines-homme", "mois-homme"];
const duration = ["jours", "semaines", "mois"];
const monthlyDays = 21;

function parseRhythm(value: string, max: number) {
  const parsed = Number(value.trim().replace(",", "."));
  return /^\d+(?:[.,]\d+)?$/.test(value.trim()) && parsed >= 0.01 && parsed <= max ? parsed : null;
}

export function Workload({ data, selected, select }: {
  data: EstimateSynthesis; selected: string; select(id: string): void;
}) {
  const [daily, setDaily] = useState("8");
  const [weekly, setWeekly] = useState("5");
  const [people, setPeople] = useState<Record<string, number>>({});
  const [unit, setUnit] = useState(0);
  const [period, setPeriod] = useState(2);
  const team = people[selected] ?? (selected ? 1 : 4);
  const changeTeam = (count: number) => setPeople(prev => ({ ...prev, [selected]: count }));
  const hours = data.roles.find(role => role.id === selected)?.hours ?? data.hours;
  const day = parseRhythm(daily, 24);
  const week = parseRhythm(weekly, 7);
  const month = week && monthlyDays * week / 5;
  const divisors = [1, week, month];
  function convert(index: number, count: number, precision: number) {
    const divisor = divisors[index];
    return day && divisor ? number(hours / day / divisor / count, precision) : "-";
  }
  if (!data.hours) return <section className={styles.card}>
    <div className={styles.row}>
      <h2>Charge de travail</h2>
      <p className="text-muted-foreground">Aucune heure de main-d&apos;œuvre renseignée.</p>
    </div>
  </section>;
  return <section className={styles.card}>
    <div className={styles.row}>
      <h2>Charge de travail</h2>
      <NativeSelect size="sm" wrapperClassName="w-auto" aria-label="Métier" value={selected} onChange={e => select(e.target.value)}>
        <option value="">Tous les métiers ({data.roles.length})</option>
        {data.roles.map(role => <option value={role.id} key={role.id}>{role.label}</option>)}
      </NativeSelect>
    </div>
    <div className={styles.load}>
      <strong>{number(hours)} h</strong>
      <div>
        <output aria-label="Charge individuelle cumulée">{convert(unit, 1, 1)}</output>
        <NativeSelect size="sm" wrapperClassName="w-auto" aria-label="Unité de charge" value={unit} onChange={e => setUnit(Number(e.target.value))}>
          {effort.map((label, i) => <option key={label} value={i}>{label}</option>)}
        </NativeSelect>
      </div>
    </div>
    <div className={styles.team}>
      <div><span>Effectif moyen</span>
        <div className={styles.adjust}>
          <Button variant="ghost" size="icon-xs" type="button" aria-label="Réduire l'effectif" disabled={team <= 1} onClick={() => changeTeam(team - 1)}><Minus size={14}/></Button>
          <output aria-label="Effectif moyen">{team}</output>
          <Button variant="ghost" size="icon-xs" type="button" aria-label="Augmenter l'effectif" disabled={team >= 50} onClick={() => changeTeam(team + 1)}><Plus size={14}/></Button>
        </div>
      </div>
      <div>
        <output aria-label="Durée estimée">≈ {convert(period, team, 2)}</output>
        <NativeSelect size="sm" wrapperClassName="w-auto" aria-label="Unité de durée" value={period} onChange={e => setPeriod(Number(e.target.value))}>
          {duration.map((label, i) => <option key={label} value={i}>{label}</option>)}
        </NativeSelect>
      </div>
    </div>
    {(!day || !week) && <p role="alert">Saisissez des valeurs positives, jusqu&apos;à 24 h par jour et 7 jours par semaine.</p>}
    <div className={styles.foot}>
      <label><Input size="sm" aria-label="Heures par jour" inputMode="decimal" value={daily} aria-invalid={!day}
        onChange={e => setDaily(e.target.value)} /> h/j</label>
      <label><Input size="sm" aria-label="Jours par semaine" inputMode="decimal" value={weekly} aria-invalid={!week}
        onChange={e => setWeekly(e.target.value)} /> j/sem.</label>
      <span>{month ? number(month) : "-"} j/mois</span>
      <Disclosure label="Calcul">
        <p>Charge = heures ÷ heures par jour ; durée = charge ÷ effectif. 21 jours par mois à 5 jours par semaine.
          Simulation : le devis ne change pas.</p>
      </Disclosure>
    </div>
  </section>;
}
