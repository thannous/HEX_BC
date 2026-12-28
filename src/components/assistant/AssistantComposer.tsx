"use client";

import { ArrowUp, Paperclip, Square, Undo2, X } from "lucide-react";
import { useRef, type FormEvent, type ReactNode, type RefObject } from "react";

import { AssistantAiSettingsMenu } from "@/components/ai/AssistantAiSettings";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Textarea } from "@/components/ui/textarea";
import { ASSISTANT_FILE_ACCEPT, assistantFileName } from "@/lib/assistant/session-files";
import { cn } from "@/lib/utils";

import { AssistantContextLabel } from "./AssistantChips";
import type { VoiceControls } from "./AssistantVoice";

/** The field's quiet controls: 36 px, no border; 44 px under 64rem, where they are touched. */
export const FIELD_CONTROL = "size-9 shrink-0 rounded-control text-(--workbook-composer-muted) hover:bg-(--workbook-composer-control) hover:text-(--workbook-composer-text) max-lg:size-11";
/** The round ink button at the field's end: send, or stop the answer. */
const INK_ROUND = "size-9 shrink-0 rounded-full border-0 bg-(--workbook-composer-send) text-(--workbook-composer-send-text) shadow-none hover:bg-(--workbook-composer-send-hover) hover:text-(--workbook-composer-send-text) max-lg:size-11";

/**
 * The assistant's field (board, blocks 2 and 3 and « La source et le coût »): the context label inside it, the message,
 * attach and the microphone as quiet controls, the round ink send button; under it one status line, the source and its
 * cost as a quiet button that opens « Réglages IA », and the keys' hint at its end, absent on a touch screen. The files
 * to send stand above the field. Entrée sends, Maj+Entrée goes to the line.
 */
export function AssistantComposer({ voice, label, onRemoveLabel, restorable, onRestoreLabel, labelButtonRef, input, onInput, inputRef, placeholder, files,
  onAddFiles, onRemoveFile, error, pending, canSend, onSubmit, onStop, droppable, source, problem, statusLine = true }: {
  voice: VoiceControls;
  /** What the next message is about, or none (MergeOne's help). */
  label: { level: string; label: string } | null;
  onRemoveLabel(): void;
  /** The label last removed, which the member can put back: its name. */
  restorable: string | null;
  onRestoreLabel(): void;
  labelButtonRef: RefObject<HTMLButtonElement | null>;
  input: string;
  onInput(value: string): void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  placeholder: string;
  files: readonly File[];
  onAddFiles(files: File[]): void;
  onRemoveFile(index: number): void;
  error: string | null;
  /** An answer is being written: the send button stops it. */
  pending: boolean;
  canSend: boolean;
  onSubmit(event: FormEvent): void;
  onStop(): void;
  /** Whether a file dropped now would be taken: not while an answer is written. */
  droppable(): boolean;
  /** The source and its cost (« Forfait ChatGPT », « Clé API · 5,00 € (5,41 $ US) au plus par message »), once usable. */
  source: string | null;
  /** Why nothing can be asked yet, or a direct filter, said in the status line. */
  problem: ReactNode;
  /** Whether the status line shows; a problem is said whatever this says. */
  statusLine?: boolean;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  return (
    <form hidden={voice.active} className="flex min-w-0 flex-col gap-1"
      onSubmit={(event) => {
        // Sent from the round button, which the stop takes the place of: the focus goes back to the field, not the page.
        if (event.currentTarget.contains(document.activeElement) && document.activeElement !== inputRef.current) {
          inputRef.current?.focus({ preventScroll: true });
        }
        onSubmit(event);
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = droppable() ? "copy" : "none";
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        const dropped = Array.from(event.dataTransfer.files);
        if (dropped.length && droppable()) onAddFiles(dropped);
      }}>
      {files.length ? <>
        <ul aria-label="Fichiers à envoyer" className="m-0 flex list-none flex-wrap gap-2 p-0">
          {files.map((file, index) => (
            <li key={index} className="flex min-w-0 max-w-full items-center gap-1 rounded-tag bg-(--workbook-composer-control) ps-2 text-xs text-(--workbook-composer-text)">
              <span className="truncate">{assistantFileName(file.name)}</span>
              <IconButton type="button" size="icon-xs" label={`Retirer ${assistantFileName(file.name)}`} icon={<X aria-hidden="true" />}
                className="shrink-0 text-(--workbook-composer-text) hover:bg-(--workbook-composer-surface) hover:text-(--workbook-composer-text) max-lg:size-11"
                onClick={() => onRemoveFile(index)} />
            </li>
          ))}
        </ul>
        <p className="m-0 text-xs text-(--workbook-composer-muted)">Les fichiers seront transmis à la source IA choisie avec ce message.</p>
      </> : null}
      <div className="flex min-w-0 flex-wrap items-end gap-x-2 rounded-control border border-(--workbook-composer-border) bg-(--workbook-composer-field) p-1 ps-2 focus-within:border-(--workbook-composer-muted)">
        <span className="flex h-9 min-w-0 max-w-full items-center gap-1 max-lg:h-11 lg:max-w-[45%] lg:shrink-0">
          {label ? <AssistantContextLabel key={label.level} label={label.label} onRemove={onRemoveLabel} buttonRef={labelButtonRef} />
            // The board's « Aucune étiquette »: nothing of the page goes with the message, MergeOne's help answers.
            : <span className="truncate text-xs text-(--workbook-composer-muted)" data-testid="assistant-no-label">L&apos;aide de MergeOne répond</span>}
          {restorable ? (
            <IconButton type="button" size="icon-xs" label={`Remettre ${restorable}`} icon={<Undo2 aria-hidden="true" className="size-3" />}
              onClick={onRestoreLabel}
              className="size-6 shrink-0 rounded-tag text-(--workbook-composer-muted) hover:bg-(--workbook-composer-control) hover:text-(--workbook-composer-text) max-lg:size-11" />
          ) : null}
        </span>
        {/* The text being written and its controls: one row, the send button at its end edge. When the label and this
            row cannot share a line, the label takes its own above, never the buttons under it. */}
        <div className="flex min-w-0 grow basis-56 items-end gap-2">
          <Textarea ref={inputRef} rows={1} value={input} onChange={(event) => onInput(event.target.value)}
            aria-label="Votre message à l'assistant" data-testid="assistant-input" placeholder={placeholder} maxLength={4000}
            // 16 px under 64rem, so that a phone does not zoom the page on focus.
            className="max-h-32 min-h-9 w-auto min-w-0 flex-1 resize-none rounded-none border-0 bg-transparent px-1 py-2 text-sm leading-reading text-(--workbook-composer-text) shadow-none placeholder:text-(--workbook-composer-muted) focus-visible:ring-0 max-lg:min-h-11 max-lg:py-2 max-lg:text-md"
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey) return;
              event.preventDefault();
              // An input method composing a word (Japanese, Chinese…) confirms it with Entrée: that is not a send.
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              event.currentTarget.form?.requestSubmit();
            }} />
          <input type="file" ref={fileInput} accept={ASSISTANT_FILE_ACCEPT} multiple hidden
            onChange={(event) => {
              const selected = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = "";
              if (selected.length && droppable()) onAddFiles(selected);
            }} />
          <IconButton type="button" size="icon" label="Joindre des fichiers" icon={<Paperclip aria-hidden="true" className="size-4" />}
            disabled={pending} onClick={() => fileInput.current?.click()} className={FIELD_CONTROL} />
          {voice.mic}
          {pending ? <IconButton label="Arrêter la réponse" icon={<Square aria-hidden="true" className="size-3 fill-current" />} size="icon"
            variant="ghost" className={INK_ROUND} onClick={onStop} data-testid="assistant-stop" />
            : <Button type="submit" size="icon" disabled={!canSend} aria-label="Envoyer" data-testid="assistant-send" className={INK_ROUND}>
              <ArrowUp aria-hidden="true" className="size-4" />
            </Button>}
        </div>
      </div>
      {error ? <p role="alert" className="m-0 text-sm text-(--workbook-composer-text)">{error}</p> : null}
      {voice.notice}
      <div hidden={!statusLine && !problem} className="flex min-w-0 items-center gap-2">
        <AssistantAiSettingsMenu docked className="-ms-2">{source ?? undefined}</AssistantAiSettingsMenu>
        <p role="status" className={cn("m-0 min-w-0 flex-1 text-xs text-(--workbook-composer-muted)", !problem && "sr-only")}>{problem}</p>
        <p hidden={Boolean(problem)} className="m-0 ms-auto shrink-0 font-mono text-micro text-(--workbook-composer-muted) pointer-coarse:hidden">
          Entrée envoie - Maj Entrée, à la ligne
        </p>
      </div>
    </form>
  );
}
