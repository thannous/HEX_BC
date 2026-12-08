"use client";

import { useId, useState } from "react";

import type { FocusTarget } from "@/components/ui/focus-target";

import type { CountMarksContextValue, CountMarksTarget } from "@/components/takeoff/count-marks/CountMarksScope";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import {
  TAKEOFF_COUNT_MARK_REASON_LABELS,
  TAKEOFF_COUNT_MARK_REMOVAL_REASONS,
  type TakeoffCountMarkRemovalReason,
} from "@/lib/takeoff/count-marks";
import { COUNT_MARK_SHOWN_STATE_LABELS, countMarkPlace, isDraftMarkId, type CountMarkShown } from "@/lib/takeoff/count-marks-view";

/**
 * The dialogs of « Repères du poste »: the reason of a removal, the item a mark is given to, and the member's word when a
 * gesture lands beside a retained mark (asked by the screen, or by the database refusing a save). The screen never
 * decides « same object » or « distinct ».
 */

const NOTE_MAX = 500;

/** Where the focus goes when a gesture's dialog closes and the control that opened it went with the gesture. */
type Fallback = () => HTMLElement | null;

/**
 * The focus once a dialog closes: back where it was when it opened, while that is still on the page; else where the member
 * continues (a foot button the gesture removed, « Retenir », « Retirer », leaves the keyboard on nothing otherwise).
 */
function useReturnFocus(fallback: Fallback): FocusTarget {
  const [opener] = useState(() => (typeof document === "undefined" ? null : document.activeElement as HTMLElement | null));
  return () => (opener?.isConnected && opener !== document.body ? opener : fallback());
}

function RemoveDialog({ mark, number, onClose, onConfirm, fallback }: { mark: CountMarkShown; number: number; onClose: () => void;
  onConfirm: (reason: TakeoffCountMarkRemovalReason, note: string | null) => void; fallback: Fallback }) {
  const finalFocus = useReturnFocus(fallback);
  const noteId = useId();
  const [reason, setReason] = useState<TakeoffCountMarkRemovalReason | null>(null);
  const [note, setNote] = useState("");
  const trimmed = note.trim();
  const complete = reason !== null && trimmed.length <= NOTE_MAX && (reason !== "other" || trimmed.length > 0);
  const confirm = () => { if (complete) onConfirm(reason!, trimmed || null); };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent size="sm" finalFocus={finalFocus}>
        <DialogHeader>
          <DialogTitle>Retirer le repère {number}</DialogTitle>
          <DialogDescription>
            {COUNT_MARK_SHOWN_STATE_LABELS[mark.state]} à {countMarkPlace(mark)} de la page. Le retrait est enregistré avec son motif ;
            le repère reste dans l’historique et peut être rétabli.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4" onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || (event.target as HTMLElement).closest("button")) return;
          event.preventDefault();
          confirm();
        }}>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">Motif du retrait</legend>
            {TAKEOFF_COUNT_MARK_REMOVAL_REASONS.map((value) => (
              <label key={value} className="flex items-center gap-2 text-sm">
                <input type="radio" name="repere-retrait-motif" value={value} checked={reason === value} onChange={() => setReason(value)} />
                {TAKEOFF_COUNT_MARK_REASON_LABELS[value]}
              </label>
            ))}
          </fieldset>
          <Field>
            <FieldLabel htmlFor={noteId}>{reason === "other" ? "Note (obligatoire)" : "Note (facultative)"}</FieldLabel>
            <Textarea id={noteId} rows={2} value={note} maxLength={NOTE_MAX} onChange={(event) => setNote(event.target.value)} />
            <FieldDescription>{NOTE_MAX} caractères au plus.</FieldDescription>
          </Field>
        </div>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Annuler</DialogClose>
          <Button variant="danger" disabled={!complete} onClick={confirm}>Retirer le repère</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReattributeDialog({ number, targets, onClose, onConfirm, fallback }: { number: number; targets: CountMarksTarget[]; onClose: () => void;
  fallback: Fallback;
  onConfirm: (target: CountMarksTarget) => void }) {
  const finalFocus = useReturnFocus(fallback);
  const [chosen, setChosen] = useState<string | null>(null);
  const target = targets.find(({ answerId }) => answerId === chosen) ?? null;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent size="sm" finalFocus={finalFocus}>
        <DialogHeader>
          <DialogTitle>Affecter le repère {number} à un autre poste</DialogTitle>
          <DialogDescription>
            Le repère est retiré de ce poste et retenu pour le poste choisi, dans la même lecture : les deux décomptes changent.
          </DialogDescription>
        </DialogHeader>
        <fieldset className="flex max-h-64 flex-col gap-2 overflow-y-auto" onKeyDown={(event) => {
          if (event.key === "Enter" && target) {
            event.preventDefault();
            onConfirm(target);
          }
        }}>
          <legend className="mb-1 text-sm font-medium">Poste qui reçoit le repère</legend>
          {targets.map((option) => (
            <label key={option.answerId} className="flex items-center gap-2 text-sm">
              <input type="radio" name="repere-affectation" value={option.answerId} checked={chosen === option.answerId}
                onChange={() => setChosen(option.answerId)} />
              {option.label}
            </label>
          ))}
        </fieldset>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Annuler</DialogClose>
          <Button disabled={!target} onClick={() => { if (target) onConfirm(target); }}>Affecter</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function QuestionDialog({ marks, numbers, fallback }: { marks: CountMarksContextValue; numbers: Record<string, number>;
  fallback: Fallback }) {
  return marks.question ? <AskedQuestion marks={marks} numbers={numbers} question={marks.question} fallback={fallback} /> : null;
}

function AskedQuestion({ marks, numbers, question, fallback }: { marks: CountMarksContextValue; numbers: Record<string, number>;
  question: NonNullable<CountMarksContextValue["question"]>; fallback: Fallback }) {
  const finalFocus = useReturnFocus(fallback);
  const near = question.neighbours.map((neighbour) => numbers[neighbour.markId] ? `le repère ${numbers[neighbour.markId]}` : "un repère retenu");
  const who = near.join(", ");
  const pointing = question.kind === "add" || question.kind === "move";
  return (
    <Dialog open onOpenChange={(open) => { if (!open) marks.answerQuestion("cancel"); }}>
      <DialogContent size="sm" finalFocus={finalFocus}>
        <DialogHeader>
          <DialogTitle>Même objet ou objet distinct ?</DialogTitle>
          <DialogDescription>
            {who.charAt(0).toUpperCase() + who.slice(1)} {near.length > 1 ? "sont retenus" : "est retenu"} pour ce poste à moins de 4 points.
            Dites s’il s’agit du même objet ou d’un objet distinct : l’écran ne le décide pas.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2" data-testid="reperes-question">
          {question.kind === "add" ? (
            <Button variant="outline" onClick={() => marks.answerQuestion({ object: "same", sameAs: question.neighbours[0]!.markId })}>
              Même objet : ne rien ajouter
            </Button>
          ) : null}
          {!pointing ? question.neighbours.map((neighbour) => (
            <Button key={neighbour.markId} variant="outline" onClick={() => marks.answerQuestion({ object: "same", sameAs: neighbour.markId })}>
              {isDraftMarkId(neighbour.markId) ? "Même objet que votre ajout non enregistré : retirer l’ajout"
                : `Même objet que ${numbers[neighbour.markId] ? `le repère ${numbers[neighbour.markId]}` : "le repère retenu"}`}
            </Button>
          )) : null}
          <Button onClick={() => marks.answerQuestion({ object: "distinct" })}>
            {question.kind === "add" ? "Objet distinct : ajouter" : question.kind === "move" ? "Objet distinct : déplacer" : "Objet distinct"}
          </Button>
        </div>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" />}>Annuler</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RefusedQuestionDialog({ marks, numbers }: { marks: CountMarksContextValue; numbers: Record<string, number> }) {
  const asked = marks.refusedQuestion;
  if (!asked) return null;
  const decides = asked.op === "retain" || asked.op === "restore";
  // Each mark by its number in the list and its place on the page, so that two neighbours are told apart; one not loaded
  // yet is being read (the scope reads the page's next lots for it).
  const loaded = (markId: string) => marks.shown.find((mark) => mark.markId === markId) ?? null;
  // A reattribution's target retains the marks named: read from its page, named by its item and their place.
  const targetLabel = marks.targets.find((target) => target.answerId === asked.answerId)?.label ?? "l’autre poste";
  // A neighbour read for the question (another answer's, or another page's than the one shown), else one of the page shown.
  const neighbour = (markId: string) => marks.refusedNeighbours[markId] ?? null;
  const onOtherPage = (markId: string) => {
    const other = neighbour(markId);
    return other && other.page !== marks.page ? `, page ${other.page}` : "";
  };
  const named = (markId: string) => {
    if (isDraftMarkId(markId)) return "votre ajout non enregistré";
    const other = neighbour(markId);
    if (other) {
      return asked.answerId !== marks.answer?.answerId
        ? `le repère retenu de « ${targetLabel} » (${countMarkPlace(other)})${onOtherPage(markId)}`
        : `le repère retenu (${countMarkPlace(other)})${onOtherPage(markId)}`;
    }
    const mark = loaded(markId);
    return mark && numbers[markId] ? `le repère ${numbers[markId]} (${countMarkPlace(mark)})` : "un repère retenu hors de la liste chargée";
  };
  // Choosing one brings it to the centre, its page's sheet shown first.
  const show = (markId: string) => {
    const other = neighbour(markId);
    if (other) marks.centreOn(other.page, other);
    else marks.select(markId, { announce: false });
  };
  const inspectable = (markId: string) => !isDraftMarkId(markId) && (neighbour(markId) !== null || loaded(markId) !== null);
  const asThat = (markId: string) => { const text = named(markId); return text.startsWith("un ") ? `qu’${text}` : `que ${text}`; };
  const sameLabel = (markId: string) => isDraftMarkId(markId) ? "Même objet que votre ajout non enregistré : retirer l’ajout"
    : decides ? `Même objet ${asThat(markId)}`
      : asked.op === "add" ? `Même objet ${asThat(markId)} : ne rien ajouter`
        : asked.op === "move" ? `Même objet ${asThat(markId)} : annuler le déplacement`
          : `Même objet ${asThat(markId)} : ne pas affecter`;
  const neighbours = [...asked.twins, ...asked.additions];
  return (
    <Dialog open onOpenChange={(open) => { if (!open) marks.answerRefused("cancel"); }}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Même objet ou objet distinct ?</DialogTitle>
          <DialogDescription>
            À moins de 4 points de ce geste, l’enregistrement a trouvé ce qui est déjà retenu pour ce poste :
            {" "}{neighbours.map(named).join(", ")}. Dites s’il s’agit du même objet ou d’un objet distinct : l’écran ne le décide pas.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2" data-testid="reperes-question-refus">
          {/* Every neighbour named can be inspected, whatever the answer offered below. */}
          <ul aria-label="Repères retenus nommés" className="flex flex-col gap-1">
            {neighbours.filter(inspectable).map((markId) => (
              <li key={markId}>
                <Button size="xs" variant="ghost" onClick={() => show(markId)}>Voir {named(markId)}</Button>
              </li>
            ))}
          </ul>
          {/* A non-decision gesture onto a known object is withdrawn once (whatever the neighbour). */}
          {(decides ? neighbours : neighbours.slice(0, 1)).map((markId) => (
            // Choosing one (by the keyboard or the pointer) centres it on the plan.
            <Button key={markId} variant="outline" onFocus={() => show(markId)}
              onClick={() => {
                show(markId);
                marks.answerRefused({ object: "same", sameAs: markId });
              }}>
              {sameLabel(markId)}
            </Button>
          ))}
          <Button onClick={() => marks.answerRefused({ object: "distinct" })}>Objet distinct</Button>
        </div>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" />}>Annuler</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Every dialog the marks' gestures open, from the window's buttons, the list's keys or the plan's. */
export function CountMarksDialogs({ marks, numbers, fallbackFocus }: { marks: CountMarksContextValue; numbers: Record<string, number>;
  /** Where the member continues when the control that opened a dialog went with its gesture. */
  fallbackFocus: Fallback }) {
  const dialogMark = marks.dialog ? marks.shown.find((mark) => mark.markId === marks.dialog!.markId) ?? null : null;
  return (
    <>
      {marks.dialog?.kind === "remove" && dialogMark ? (
        <RemoveDialog mark={dialogMark} number={numbers[dialogMark.markId] ?? 0} onClose={marks.closeDialog}
          onConfirm={(reason, note) => { marks.closeDialog(); marks.remove(dialogMark.markId, reason, note); }} fallback={fallbackFocus} />
      ) : null}
      {marks.dialog?.kind === "reattribute" && dialogMark ? (
        <ReattributeDialog number={numbers[dialogMark.markId] ?? 0} targets={marks.targets} onClose={marks.closeDialog}
          onConfirm={(target) => { marks.closeDialog(); void marks.reattribute(dialogMark.markId, target); }} fallback={fallbackFocus} />
      ) : null}
      <QuestionDialog marks={marks} numbers={numbers} fallback={fallbackFocus} />
      <RefusedQuestionDialog marks={marks} numbers={numbers} />
    </>
  );
}
