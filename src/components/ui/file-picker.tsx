"use client"

import * as React from "react"
import { UploadIcon } from "lucide-react"

import { buttonVariants } from "@/components/ui/button"
import { formatFileSize } from "@/lib/file-validation"
import { cn } from "@/lib/utils"

type NativeProps = Omit<React.ComponentProps<"input">, "type" | "value" | "defaultValue" | "onChange" | "multiple" | "children" | "size">

export type FilePickerProps = NativeProps & {
  /** The file chosen, or what the screen kept of it. */
  file: { name: string; size?: number } | null
  /**
   * The file just chosen; null when the browser gives none back. A dropped file may not be one of `accept`: check it,
   * and return `false` to refuse it: it leaves the field, and the same file can be chosen again once corrected.
   */
  onFile: (file: File | null) => void | false
  /** What is accepted, in a few words: « CSV ou XLSX, 10 Mo maximum ». It describes the field. */
  hint?: React.ReactNode
  /** A dashed area that says a file can be dropped on it, for the step whose whole work is the file. */
  dropzone?: boolean
}

/**
 * The choice of one file, in French whatever the browser's language: « Choisir un fichier », then the file's name and
 * size. The native input lies over it, unseen: it keeps the focus, the click, the drop, its form `name`, and its own
 * accessible name, given by a `FieldLabel htmlFor` or an `aria-label`. Every other prop goes to that input (`id`,
 * `ref`, `accept`, `required`, `disabled`, `aria-describedby`).
 */
export function FilePicker({ file, onFile, hint, dropzone = false, className, disabled, ref, "aria-describedby": describedBy, ...input }: Readonly<FilePickerProps>) {
  const [over, setOver] = React.useState(false)
  const own = React.useRef<HTMLInputElement>(null)
  const hintId = React.useId()
  React.useImperativeHandle(ref, () => own.current!, [])
  // Put aside by the screen, the file leaves the input too: the same one can be chosen again.
  React.useEffect(() => {
    if (!file && own.current?.value) own.current.value = ""
  }, [file])
  return (
    <div
      data-slot="file-picker"
      data-over={over ? "" : undefined}
      onDragEnter={() => setOver(!disabled)}
      onDragLeave={() => setOver(false)}
      onDrop={() => setOver(false)}
      className={cn(
        "relative flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 rounded-control text-sm",
        "has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-ring",
        dropzone ? "border border-dashed border-border-strong bg-surface-subtle p-6" : "w-fit max-w-full",
        over && "bg-accent",
        className,
      )}
    >
      {/* What the input shows in place of the browser's own words; the input alone is read out. */}
      <span aria-hidden="true" className={cn(buttonVariants({ variant: "outline" }), "pointer-coarse:min-h-11", disabled && "opacity-50")}>
        <UploadIcon />
        {file ? "Choisir un autre fichier" : "Choisir un fichier"}
      </span>
      {file ? (
        <span className="min-w-0 wrap-anywhere text-foreground">
          {file.name}
          {file.size === undefined ? null : <span className="typo-data text-muted-foreground"> · {formatFileSize(file.size)}</span>}
        </span>
      ) : dropzone ? <span aria-hidden="true" className="text-muted-foreground pointer-coarse:hidden">ou déposez-le ici</span> : null}
      {hint ? <span id={hintId} className="min-w-0 text-muted-foreground">{hint}</span> : null}
      <input
        {...input}
        ref={own}
        type="file"
        disabled={disabled}
        aria-describedby={[describedBy, hint ? hintId : null].filter(Boolean).join(" ") || undefined}
        // The name of the file is beside it: the browser's tooltip would say « No file chosen ».
        title=""
        className="absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-default"
        onChange={(event) => {
          const field = event.currentTarget
          if (onFile(field.files?.[0] ?? null) === false) field.value = ""
        }}
      />
    </div>
  )
}
