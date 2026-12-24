"use client";

import { useState } from "react";
import {
  CalendarDays,
  ClipboardCheck,
  FileSpreadsheet,
  Handshake,
  ChartNoAxesCombined,
  RotateCcw,
  CheckCheck,
} from "lucide-react";
import { PageLayout } from "@/components/layout/page-layout";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { accepted, issues, changeShift, advance, type Week, type Ticket, type Person } from "./model";
import { findings } from "./findings";
import { WeekGrid } from "./WeekGrid";
import { ShiftDialog } from "./ShiftDialog";
import { Review, Tickets, Payroll, Finance } from "./panels";
import styles from "./planning.module.css";

function completed(initial: Week): Week {
  return {
    people: initial.people.map((p) => ({
      ...p,
      shifts: p.shifts.map((s) => (s.pending ? { ...s, pending: false, parts: s.plan, approved: s.plan } : s)),
    })),
    tickets: initial.tickets.map((t) => ({ ...t, stage: "approved" })),
  };
}

export function PlanningPreview({ initialWeek }: { initialWeek: Week }) {
  const [week, setWeek] = useState(initialWeek);
  const [view, setView] = useState("week");
  const [ticketId, setTicketId] = useState(initialWeek.tickets[0].ref);
  const [edit, setEdit] = useState<{ id: string; day: number; plan: boolean } | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const ticket = week.tickets.find((t) => t.ref === ticketId)!;
  const selected = week.people.find((p) => p.id === edit?.id);
  const count = issues(week).length + week.tickets.filter((t) => !accepted(t)).length;
  const found = findings(week);
  function openTicket(t: Ticket) {
    setTicketId(t.ref);
    setView("tickets");
  }
  function openDay(person: Person, day: number, plan = false) {
    setEdit({ id: person.id, day, plan });
  }
  function reset(done: boolean) {
    setWeek(done ? completed(initialWeek) : initialWeek);
    setResetKey((k) => k + 1);
    setEdit(null);
  }
  const header = (
    <PageHeader
      title="Planning et heures"
      tag={<Badge>Aperçu</Badge>}
      description="Données fictives du 7 au 11 décembre 2026 · rien n’est enregistré"
      actions={
        <>
          <Button variant="outline" onClick={() => reset(false)}>
            <RotateCcw />
            Rejouer
          </Button>
          <Button variant="outline" onClick={() => reset(true)}>
            <CheckCheck />
            Semaine validée
          </Button>
        </>
      }
    />
  );
  return (
    <Tabs value={view} onValueChange={(v) => setView(String(v))}>
      <PageLayout
        className={styles.page}
        header={header}
        tabs={
          <div className={styles.tabs}>
            <TabsList aria-label="Planning et heures" variant="line">
              <TabsTrigger value="week">
                <CalendarDays />
                Semaine
              </TabsTrigger>
              <TabsTrigger value="review">
                <ClipboardCheck />
                Contrôle{" "}
                {count > 0 && (
                  <Badge variant="warning" size="sm">
                    {count}
                  </Badge>
                )}
              </TabsTrigger>
              <TabsTrigger value="tickets">
                <Handshake />
                Bons de régie
              </TabsTrigger>
              <TabsTrigger value="pay">
                <FileSpreadsheet />
                Prépaie
              </TabsTrigger>
              <TabsTrigger value="finance">
                <ChartNoAxesCombined />
                Finance
              </TabsTrigger>
            </TabsList>
          </div>
        }
      >
        <TabsContent value="week">
          <WeekGrid
            key={resetKey}
            week={week}
            found={found}
            review={() => setView("review")}
            openDay={openDay}
            openTicket={openTicket}
            count={count}
            update={(p, day, action) => setWeek((w) => changeShift(w, p.id, day, action))}
          />
        </TabsContent>
        <TabsContent value="review">
          <Review week={week} found={found} openTicket={openTicket} openDay={openDay} />
        </TabsContent>
        <TabsContent value="tickets">
          <Tickets
            week={week}
            ticket={ticket}
            openTicket={openTicket}
            step={() => setWeek((w) => advance(w, ticket))}
          />
        </TabsContent>
        <TabsContent value="pay">
          <Payroll week={week} review={() => setView("review")} />
        </TabsContent>
        <TabsContent value="finance">
          <Finance week={week} />
        </TabsContent>
      </PageLayout>
      {selected && edit && (
        <ShiftDialog
          person={selected}
          day={edit.day}
          plan={edit.plan}
          close={() => setEdit(null)}
          submit={(action) => {
            setWeek((w) => changeShift(w, selected.id, edit.day, action));
            setEdit(null);
          }}
        />
      )}
    </Tabs>
  );
}
