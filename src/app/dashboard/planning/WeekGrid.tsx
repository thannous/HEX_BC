import { useState } from "react";
import { ChevronRight, ChevronDown } from "lucide-react";
import { FilterRow } from "@/components/TableFilterBar/FilterRow";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { CellInput } from "@/components/ui/cell-input";
import { Chip, ChoiceChips } from "@/components/ui/chips";
import { InfoPopover } from "@/components/ui/info-popover";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  days,
  keys,
  sites,
  total,
  hours,
  h,
  keepStarts,
  notation,
  parse,
  planProblem,
  summarize,
  accepted,
  tickLabels,
  type Person,
  type Week,
  type Ticket,
  type Shift,
} from "./model";
import { dayFindings, findingsSummary, type Finding } from "./findings";
import type { Change } from "./ShiftDialog";
import { capacity } from "./slots";
import styles from "./planning.module.css";

type Props = {
  week: Week;
  found: Finding[];
  review: () => void;
  openDay: (p: Person, day: number, plan: boolean) => void;
  openTicket: (t: Ticket) => void;
  update: (p: Person, day: number, action: Change) => void;
};
const normalize = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();

function Entry({
  label,
  shift,
  plan,
  commit,
  error,
}: {
  label: string;
  shift: Shift;
  plan: boolean;
  commit: (action: Change) => void;
  error: (s: string) => void;
}) {
  const value = notation(plan ? shift.plan : shift.parts);
  const [draft, setDraft] = useState(value);
  return (
    <CellInput
      aria-label={label}
      value={draft}
      placeholder="À saisir"
      className="text-center"
      onFocus={(e) => e.target.select()}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") setDraft(value);
      }}
      onBlur={() => {
        if (draft === value) return;
        const typed = parse(draft, plan ? capacity : shift.present, plan);
        const parts = plan && typeof typed !== "string" ? keepStarts(typed, shift.plan) : typed;
        const problem = typeof parts === "string" ? parts : plan ? planProblem(parts, shift.absence) : null;
        setDraft(value);
        if (typeof parts === "string" || problem) {
          error(label + " · " + problem);
          return;
        }
        error("");
        commit({ kind: plan ? "plan" : "submit", parts });
      }}
    />
  );
}

function DayCell({
  p,
  i,
  plan,
  found,
  compact,
  openDay,
  update,
  error,
}: {
  p: Person;
  i: number;
  plan: boolean;
  found: Finding[];
  compact: boolean;
  openDay: Props["openDay"];
  update: Props["update"];
  error: (message: string) => void;
}) {
  const s = p.shifts[i],
    parts = plan ? s.plan : s.parts;
  const absent = s.absence;
  const notes = dayFindings(found, p, i, plan);
  const label = p.name + " · " + days[i];
  const text =
    !plan && !s.present && p.supplier
      ? "Annulé"
      : !parts.length
        ? absent
          ? "Abs."
          : "À saisir"
        : notation(parts) + (absent ? " + " + absent + "A" : "");
  const explained = label + " · " + text + notes.map((note) => " · " + note.text).join("");
  return (
    <div
      className={styles.slot}
      data-site={parts[0]?.site}
      data-alert={notes.length > 0 || (!plan && (s.pending || (p.supplier && !s.present))) || undefined}
      data-absence={!!absent || undefined}
    >
      {!compact && !p.supplier && s.present > 0 && (
        <div className={styles.inlineEdit}>
          <Entry
            key={notation(parts) + plan}
            label={label}
            shift={s}
            plan={plan}
            commit={(action) => update(p, i, action)}
            error={error}
          />
          {absent > 0 && <span>{absent}A</span>}
        </div>
      )}
      <Button
        variant="ghost"
        type="button"
        className={styles.open}
        aria-label={explained}
        title={explained}
        onClick={() => openDay(p, i, plan)}
      >
        <span>{text}</span>
        <ChevronRight size={14} aria-hidden="true" />
      </Button>
    </div>
  );
}

export function WeekGrid({ week, found, review, openDay, openTicket, update }: Props) {
  const [mode, setMode] = useState("Vue 50");
  const [plan, setPlan] = useState(false);
  const [filter, setFilter] = useState("Tous");
  const [query, setQuery] = useState("");
  const [site, setSite] = useState("");
  const [only, setOnly] = useState(false);
  const [day, setDay] = useState(2);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [error, setError] = useState("");
  const compact = mode === "Vue 50";
  const tickets = new Map(week.tickets.map((t) => [t.team, t]));
  const matches = week.people.filter((p) => {
    const ticket = tickets.get(p.team);
    return (
      (filter === "Tous" || p.supplier === (filter === "Régie")) &&
      (!only || (ticket ? !accepted(ticket) : p.shifts.some((s) => s.pending))) &&
      (!site || p.shifts.some((s) => [...s.parts, ...s.plan].some((a) => a.site === site))) &&
      normalize(p.name + " " + p.team + " " + p.id).includes(normalize(query))
    );
  });
  /** The chip pressed already counts its people: the number is said again only once they are narrowed further. */
  const narrowed = matches.length < week.people.filter((p) => filter === "Tous" || p.supplier === (filter === "Régie")).length;
  const teams = Array.from(new Set(matches.map((p) => p.team)));
  const totals = summarize(matches);
  const shown = new Set(matches.map((p) => p.id));
  const alerts = findingsSummary(found.filter((f) => f.plan === plan && shown.has(f.person.id)));
  const showDay = (s: Shift) => hours(plan ? s.plan : s.parts);
  const groups =
    compact && teams.length > 1
      ? [teams.filter((_, i) => i % 2 === 0), teams.filter((_, i) => i % 2 === 1)]
      : [teams];
  function group(team: string) {
    const members = matches.filter((p) => p.team === team);
    const t = tickets.get(team);
    const summary = summarize(members);
    const open = mode !== "Groupes" || expanded.includes(team) || !!query || only;
    const pending = members.find((p) => p.shifts.some((s) => s.pending));
    const status = t
      ? tickLabels[t.stage]
      : pending
        ? "À traiter"
        : summary.absence
          ? h(summary.absence) + " abs."
          : "Validé";
    const control =
      t || pending ? (
        <Button
          variant="ghost"
          className={t && accepted(t) ? styles.good : styles.warn}
          type="button"
          onClick={() => {
            if (t) openTicket(t);
            else if (pending)
              openDay(
                pending,
                pending.shifts.findIndex((s) => s.pending),
                false,
              );
          }}
        >
          {status}
        </Button>
      ) : (
        status
      );
    return (
      <tbody key={team} data-supplier={t ? true : undefined}>
        <tr className={styles.team}>
          <th scope="rowgroup">
            {mode === "Groupes" && !query && !only ? (
              <Button
                variant="ghost"
                type="button"
                className={styles.fold}
                aria-expanded={open}
                onClick={() => setExpanded(open ? expanded.filter((k) => k !== team) : [...expanded, team])}
              >
                {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                {team} · {members.length}
              </Button>
            ) : (
              <>
                {t ? "Régie · " : ""}
                {team} · {members.length}
              </>
            )}
          </th>
          {compact && (
            <td colSpan={5} className={styles.compactStatus}>
              {control}
            </td>
          )}
          {days.map((d, i) => (
            <td key={d} data-day={i === day} className={styles.day}>
              {h(total(members, (p) => showDay(p.shifts[i])))}
            </td>
          ))}
          {!compact && (
            <>
              <td className={styles.extra}>{h(summary.planned)}</td>
              <td className={styles.extra}>{h(summary.present)}</td>
            </>
          )}
          <td>{h(compact && plan ? summary.planned : summary.allocated)}</td>
          <td className={styles.check}>{control}</td>
        </tr>
        {open &&
          members.map((p) => {
            const sums = summarize([p]);
            return (
              <tr key={p.id} className={styles.person}>
                <th scope="row">{p.name}</th>
                {days.map((d, i) => (
                  <td key={d} className={styles.day} data-day={i === day}>
                    <DayCell
                      p={p}
                      i={i}
                      compact={compact}
                      plan={plan}
                      found={found}
                      openDay={openDay}
                      update={update}
                      error={setError}
                    />
                  </td>
                ))}
                {!compact && (
                  <>
                    <td className={styles.extra}>{h(sums.planned)}</td>
                    <td className={styles.extra}>{h(sums.present)}</td>
                  </>
                )}
                <td>{h(compact && plan ? sums.planned : sums.allocated)}</td>
                <td className={styles.check}>
                  {p.supplier
                    ? "Régie"
                    : p.shifts.some((s) => s.pending)
                      ? "À traiter"
                      : sums.absence
                        ? h(sums.absence) + " abs."
                        : "Validé"}
                </td>
              </tr>
            );
          })}
      </tbody>
    );
  }
  return (
    <div className={styles.stack}>
      <FilterRow>
        <ChoiceChips
          variant="filter"
          label="Personnes"
          options={["Tous", "Salariés", "Régie"].map((f) => ({
            value: f,
            label: f,
            count: week.people.filter((p) => f === "Tous" || p.supplier === (f === "Régie")).length,
          }))}
          value={filter}
          onValueChange={setFilter}
        />
        <Input
          size="sm"
          type="search"
          className={styles.query}
          placeholder="Nom, équipe…"
          aria-label="Nom ou équipe"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <NativeSelect
          size="sm"
          wrapperClassName={styles.query}
          aria-label="Personnes affectées au site"
          value={site}
          onChange={(e) => setSite(e.target.value)}
        >
          <option value="">Tous les sites</option>
          {keys.map((k) => (
            <option key={k} value={k}>
              {sites[k].name}
            </option>
          ))}
        </NativeSelect>
        <Chip variant="filter" aria-pressed={only} onClick={() => setOnly(!only)}>
          À traiter
        </Chip>
        {/* What the grid shows, together: on a tablet they take a second row, never one of them alone. */}
        <div className="flex flex-wrap gap-2">
          <ChoiceChips
            variant="filter"
            label="Relevé"
            options={["Prévu", "Réel"].map((label) => ({ value: label, label }))}
            value={plan ? "Prévu" : "Réel"}
            onValueChange={(label) => setPlan(label === "Prévu")}
          />
          <ChoiceChips
            variant="filter"
            label="Affichage"
            options={["Groupes", "Personnes", "Vue 50"].map((m) => ({ value: m, label: m }))}
            value={mode}
            onValueChange={setMode}
          />
        </div>
      </FilterRow>
      <div className={styles.summary}>
        {narrowed && (
          <strong>
            {matches.length} personne{matches.length === 1 ? "" : "s"}
          </strong>
        )}
        <span>
          Prévu <b>{h(totals.planned)}</b>
        </span>
        <span>
          Présence <b>{h(totals.present)}</b>
        </span>
        <span>
          Imputé <b>{h(totals.allocated)}</b>
        </span>
        <span>
          Dont régie <b>{h(summarize(matches.filter((p) => p.supplier)).allocated)}</b>
        </span>
        {alerts && (
          <Button variant="link" className={styles.warn} onClick={review}>
            {alerts}
          </Button>
        )}
      </div>
      {site && <p>Toutes les heures de ces personnes sont affichées, tous sites compris.</p>}
      {error && (
        <Alert variant="danger">{error}</Alert>
      )}
      <div className={styles.dayPicker}>
        {days.map((d, i) => (
          <Button variant="ghost" key={d} aria-pressed={day === i} onClick={() => setDay(i)}>
            {d}
          </Button>
        ))}
      </div>
      {matches.length === 0 ? (
        <p>
          Aucun résultat.{" "}
          <Button
            variant="link"
            onClick={() => {
              setFilter("Tous");
              setOnly(false);
              setQuery("");
              setSite("");
            }}
          >
            Effacer les filtres
          </Button>
        </p>
      ) : (
        <div className={styles.grid} data-compact={compact} data-double={groups.length === 2}>
          {groups.map((list, n) => (
            <div className={styles.scroll} key={n}>
              <table className={styles.week} aria-label={"Semaine · " + list.join(", ")}>
                <thead>
                  <tr>
                    <th>Équipe / personne</th>
                    {days.map((d, i) => (
                      <th key={d} className={styles.day} data-day={i === day}>
                        {d}
                      </th>
                    ))}
                    {!compact && (
                      <>
                        <th className={styles.extra}>Prévu</th>
                        <th className={styles.extra}>Présent</th>
                      </>
                    )}
                    <th>{compact && plan ? "Prévu" : "Imputé"}</th>
                    <th className={styles.check}>Contrôle</th>
                  </tr>
                </thead>
                {list.map(group)}
              </table>
            </div>
          ))}
        </div>
      )}
      <div className={styles.legend}>
        {keys.map((k) => (
          <span key={k} data-site={k}>
            <b>{k}</b> {sites[k].name}
          </span>
        ))}
        <span>A · absence</span>
        <InfoPopover label="Comment saisir les heures" title="Saisir les heures">
          <p>
            Sélectionnez une case pour répartir les heures. En mode Personnes sur ordinateur, saisissez par exemple 4R
            3P.
          </p>
          {!plan && <p>Les absences et les pauses sont exclues des heures à imputer.</p>}
        </InfoPopover>
      </div>
    </div>
  );
}
