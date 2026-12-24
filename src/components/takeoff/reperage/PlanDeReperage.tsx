"use client";
import Link from "next/link";
import { useRef, useState } from "react";
import { EmptyState } from "@/components/layout/empty-state";
import { NativeSelect } from "@/components/ui/native-select";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { loadReperage, writeReperage } from "@/app/dashboard/affaires/_actions/takeoff-reperage";
import { affaireTakeoffZoneHref } from "@/lib/affaires/hub-panels";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { TakeoffActionError, unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import { calageOf, pageKey, type Reperage, type Reset } from "@/lib/takeoff/reperage/model";
import type { Json } from "@/types/database";
import { DetectedPassages } from "./DetectedPassages";
import { VerticalExportMenu } from "./VerticalExportMenu";
import { RepereWorkspace, stateLabel } from "./RepereWorkspace";
export function PlanDeReperage({
  project,
  projectName,
  initial,
  vertical,
}: {
  project: string;
  projectName?: string;
  initial: Reperage;
  vertical?: string;
}) {
  const [data, setData] = useState<Reperage | null>(initial);
  const firstMark = initial.marks.find((m) => m.vertical_id === vertical && !m.replace);
  const first = initial.levels.find((l) => l.id === firstMark?.level_id) ?? initial.levels[0];
  const [building, setBuilding] = useState(first?.building ?? ""),
    [levelId, setLevel] = useState(first?.id ?? "");
  const [key, setPage] = useState(firstMark?.placed_on ? pageKey(firstMark.placed_on) : ""),
    [selected, select] = useState(vertical ?? "");
  const [reset, setReset] = useState<Reset | null>(null),
    [busy, setBusy] = useState(false),
    [message, notice] = useState("");
  const [generation, refreshWorkspace] = useState(0),
    working = useRef(false);
  if (!data) return <EmptyState headingLevel={2} title="Plan de repérage indisponible" />;
  const buildings = [...new Set([...data.levels.map((l) => l.building), ...data.calages.map((c) => c.building)])];
  const levels = data.levels.filter((l) => l.building === building),
    level = levels.find((l) => l.id === levelId) ?? levels[0];
  const plan = level?.plans.find((p) => pageKey(p) === key) ?? level?.plans[0];
  const resetState = data.resets[building];
  async function reload() {
    setData(unwrapTakeoffActionResult(await loadReperage(project)));
    setReset(null);
    refreshWorkspace((v) => v + 1);
  }
  async function run(action: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    notice("");
    try {
      await action();
    } catch (e) {
      if (e instanceof TakeoffActionError && e.code === "REPERAGE_CONFLICT") {
        try {
          await reload();
        } catch {
          notice("Le repérage a changé entre-temps. Rechargez la page.");
          return;
        }
      }
      notice(userErrorMessage(e, "Impossible d’enregistrer le repérage."));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  async function write(kind: "marks" | "calages", ops: Json[]) {
    if (!data) return;
    const next = unwrapTakeoffActionResult(
      await writeReperage(project, building, kind, ops, data.stack_revision, data.register_revision),
    );
    setData(next);
    notice(kind === "marks" ? "Repérage enregistré." : "Calage enregistré.");
  }
  return (
    <div className="space-y-4">
      {buildings.length > 1 && (
        <label>
          Bâtiment{" "}
          <NativeSelect
            value={building}
            disabled={busy}
            onChange={(e) => {
              setBuilding(e.target.value);
              setLevel("");
              setPage("");
              setReset(null);
            }}
          >
            {buildings.map((b) => (
              <option key={b} value={b}>
                {b || "Bâtiment principal"}
              </option>
            ))}
          </NativeSelect>
        </label>
      )}
      {projectName && levels.length > 0 && <VerticalExportMenu projectId={project} projectName={projectName} buildings={[building]}
        revision={data.register_revision} stackRevision={data.stack_revision} reperage={data} disabled={busy} />}
      {!data.levels.length && (
        <EmptyState headingLevel={2} title="Aucun niveau du bâtiment"
          description="Enregistrez d’abord les niveaux du bâtiment dans la préparation du métré."
          action={<Link className={buttonVariants({ variant: "outline" })} href={affaireTakeoffZoneHref(project, { openOptions: true })}>Ouvrir la préparation du métré</Link>} />
      )}
      <div role="status" aria-live="polite">
        {busy ? "Lecture ou enregistrement en cours…" : message}
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(12rem,17rem)_minmax(0,1fr)]">
        <nav aria-label="Niveaux du bâtiment" className="space-y-4">
          {levels.map((l) => (
            <div key={l.id}>
              <h3 className="font-semibold">{l.level}</h3>
              {!l.plans.length && <p className="text-muted-foreground">Aucune feuille liée</p>}
              {l.plans.map((p) => (
                <Button
                  variant="outline"
                  className="block h-auto text-left"
                  key={pageKey(p)}
                  disabled={busy}
                  aria-current={l.id === level?.id && plan && pageKey(plan) === pageKey(p) ? "page" : undefined}
                  onClick={() => {
                    setLevel(l.id);
                    setPage(pageKey(p));
                    setReset(null);
                    notice("");
                  }}
                >
                  {p.zone ?? p.document_name} · p. {p.page}
                  <span className="block text-muted-foreground">{stateLabel(calageOf(data, l, p))}</span>
                </Button>
              ))}
            </div>
          ))}
        </nav>
        {level && plan ? (
          <DetectedPassages
            key={[building, generation].join("/")}
            {...{ project, data, level, plan, busy, run, reload }}
            received={setData}
          >
            {(detected, detectionPanel) => (
              <RepereWorkspace
                detected={detected}
                detectionPanel={detectionPanel}
                key={[generation, level.id, pageKey(plan)].join("/")}
                project={project}
                data={data}
                level={level}
                plan={plan}
                selected={selected}
                select={select}
                busy={busy}
                run={run}
                write={write}
                reload={reload}
                notice={notice}
              />
            )}
          </DetectedPassages>
        ) : (
          level && <p>Choisissez un niveau auquel une feuille est liée.</p>
        )}
      </div>
      {resetState?.calages > 0 && data.can_write && (
        <div>
          <Button variant="outline" disabled={busy} onClick={() => setReset(resetState)}>
            Recommencer le calage du bâtiment
          </Button>
          {reset && (
            <AlertDialog
              open
              onOpenChange={(open) => {
                if (!open && !busy) setReset(null);
              }}
            >
              <AlertDialogContent>
                <AlertDialogTitle>Recommencer le calage du bâtiment</AlertDialogTitle>
                <AlertDialogDescription>
                  {reset.calages} calages retirés, {reset.marks} repères à replacer. Confirmer pour{" "}
                  {building || "ce bâtiment"} ?
                </AlertDialogDescription>
                <AlertDialogFooter>
                  <AlertDialogCancel disabled={busy}>Annuler</AlertDialogCancel>
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await write("calages", [{ op: "reset", fingerprint: reset.fingerprint }]);
                        setReset(null);
                        refreshWorkspace((v) => v + 1);
                      })
                    }
                  >
                    Confirmer la réinitialisation
                  </Button>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </div>
      )}
    </div>
  );
}
