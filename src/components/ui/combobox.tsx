"use client"

import * as React from "react"
import * as ComboboxPrimitive from "@ui-sdk/react/combobox"
import { CheckIcon, ChevronDownIcon, Loader2Icon, PlusIcon } from "lucide-react"

import { foldText } from "@/lib/text/fold"
import { cn } from "@/lib/utils"
import { controlSizes, controlSurface, type ControlSize } from "@/components/ui/input"
import { usePopupContainer } from "@/components/ui/popup-container"

type ComboboxOption = {
  value: string
  label: string
  /** Extra search terms (reference, e-mail…) matched besides the label. */
  keywords?: string[]
  disabled?: boolean
}

type ComboboxProps = {
  options: ComboboxOption[]
  /** Selected option value; "" means none. Leave undefined for an uncontrolled field. */
  value?: string
  defaultValue?: string
  onValueChange?: (value: string) => void
  /** Text typed by the user, e.g. to drive a remote search (selection does not trigger it). */
  onQueryChange?: (query: string) => void
  /**
   * Offers, as the last entry, to create what was typed when no option bears that name (its label or one of its
   * keywords, whatever the case and accents, and the spaces with `ignoreSpaces`). Called with the trimmed text; the
   * selection is left as it was.
   */
  onCreate?: (query: string) => void
  /** Words of that entry, e.g. « Créer le fournisseur « X » ». */
  createLabel?: (query: string) => React.ReactNode
  /**
   * Also ignores whitespace, on top of case and accents, both to filter the options and to tell whether a text typed
   * is already an option's name (the create entry then stays hidden): « scilespins » finds and is « SCI Les Pins ».
   * For names a server searches, or keeps unique, regardless of their spaces.
   */
  ignoreSpaces?: boolean
  /**
   * Text the field starts with, as if typed (the create entry is offered for it), e.g. a name kept after its creation
   * was refused. Read once: give the field a new `key` to start it again with another text.
   */
  defaultInputValue?: string
  /**
   * A text that no option bears stays the value (a name without its record): Enter, or leaving the field, keeps what
   * was typed instead of putting back the selection, and the field shows it; Escape (in the field or the list) and
   * Alt+ArrowUp put back the value as it was.
   * While such a text is the value, the list offers to create it (with `onCreate`). The value is then the text itself:
   * tell it from an option's value.
   */
  allowCustomValue?: boolean
  /** Put on the input: pair it with `<FieldLabel htmlFor>`. */
  id?: string
  /** Submits the selected value through a hidden input. */
  name?: string
  placeholder?: string
  maxLength?: number
  emptyMessage?: string
  loadingMessage?: string
  isLoading?: boolean
  disabled?: boolean
  required?: boolean
  size?: ControlSize
  /** Wrapper (input group) classes. */
  className?: string
  inputClassName?: string
  "aria-label"?: string
  "aria-labelledby"?: string
  "aria-describedby"?: string
  "aria-invalid"?: boolean
}

/** An option as UI SDK lists it. */
type ComboboxItemData = { value: string; label: string; keywords?: string[]; disabled?: boolean }

type ComboboxMatchOptions = {
  /** Whitespace is ignored too: « scilespins » matches « SCI Les Pins ». */
  ignoreSpaces?: boolean
}

function normalizeSearch(value: string, { ignoreSpaces = false }: ComboboxMatchOptions = {}) {
  const folded = foldText(value)
  return ignoreSpaces ? folded.replace(/\s+/g, "") : folded
}

/** Accent- and case-insensitive match on the label and the keywords (each on its own when spaces are ignored). */
function matchesComboboxOption(option: ComboboxOption, query: string, matching: ComboboxMatchOptions = {}) {
  const needle = normalizeSearch(query.trim(), matching)
  if (!needle) return true
  const texts = [option.label, ...(option.keywords ?? [])]
  // Without spaces, joined texts would run into each other: « Alpha » + « Bravo » would bear « ab ».
  if (matching.ignoreSpaces) return texts.some((text) => normalizeSearch(text, matching).includes(needle))
  return normalizeSearch(texts.join(" ")).includes(needle)
}

/**
 * Searchable single select on UI SDK Combobox, with the control surface of `Input`
 * (role="combobox" input + listbox popup, arrows / Enter / Escape, top layer above dialogs).
 * Options are plain `{ value, label }`; the selected option stays listed while remote
 * results (`onQueryChange` + `isLoading`) replace the others.
 */
function Combobox({
  options,
  value,
  defaultValue = "",
  onValueChange,
  onQueryChange,
  onCreate,
  createLabel = (query) => `Créer « ${query} »`,
  ignoreSpaces = false,
  defaultInputValue,
  allowCustomValue = false,
  id,
  name,
  placeholder = "Rechercher…",
  maxLength,
  emptyMessage = "Aucun résultat",
  loadingMessage = "Recherche…",
  isLoading = false,
  disabled = false,
  required,
  size = "md",
  className,
  inputClassName,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
}: ComboboxProps) {
  const isControlled = value !== undefined
  const [uncontrolledValue, setUncontrolledValue] = React.useState(defaultValue)
  const currentValue = isControlled ? value : uncontrolledValue

  const optionMap = React.useMemo(
    () => new Map(options.map((option) => [option.value, option])),
    [options]
  )

  // Remote searches may drop the selected option from `options`: remember it to keep its label.
  const [knownSelection, setKnownSelection] = React.useState<ComboboxOption | null>(null)
  React.useEffect(() => {
    const option = currentValue ? optionMap.get(currentValue) : undefined
    if (option) setKnownSelection(option)
  }, [currentValue, optionMap])

  const selectedOption = currentValue
    ? (optionMap.get(currentValue) ??
      (knownSelection?.value === currentValue ? knownSelection : null))
    : null

  const getOption = React.useCallback(
    (itemValue: string) =>
      optionMap.get(itemValue) ??
      (selectedOption?.value === itemValue ? selectedOption : undefined),
    [optionMap, selectedOption]
  )

  // What is being typed, for the entry that creates it; emptied once a choice is made or the text cleared.
  const [query, setQuery] = React.useState(defaultInputValue ?? "")
  // A text put back in the field is one being typed: it filters the list and offers its creation again. UI SDK takes
  // a first text for the label of a choice, which does neither, until its controller sets it.
  const [controller] = React.useState(() => ComboboxPrimitive.createComboboxController<string>())
  const restored = React.useRef(defaultInputValue)
  React.useEffect(() => {
    if (restored.current) controller.setQuery(restored.current)
  }, [controller])
  const container = usePopupContainer(undefined)
  // A text kept as the value is offered for creation too, as long as nothing else is typed.
  const customValue = allowCustomValue && currentValue && !optionMap.has(currentValue) ? currentValue : ""
  const creatable = React.useMemo(() => {
    const typed = (query || customValue).trim()
    if (!onCreate || typed === "") return null
    const needle = normalizeSearch(typed, { ignoreSpaces })
    const taken = options.some((option) =>
      [option.label, ...(option.keywords ?? [])].some((text) => normalizeSearch(text.trim(), { ignoreSpaces }) === needle)
    )
    return taken ? null : typed
  }, [customValue, ignoreSpaces, onCreate, options, query])

  const items = React.useMemo(() => {
    const list: ComboboxItemData[] = options.map(({ value: itemValue, label, keywords, disabled: itemDisabled }) => ({
      value: itemValue,
      label,
      keywords,
      disabled: itemDisabled,
    }))
    if (selectedOption && !optionMap.has(selectedOption.value)) {
      list.push({ value: selectedOption.value, label: selectedOption.label, keywords: selectedOption.keywords })
    }
    return list
  }, [optionMap, options, selectedOption])

  return (
    <ComboboxPrimitive.Combobox<string>
      items={items}
      value={currentValue || null}
      controller={controller}
      container={container}
      defaultQuery={defaultInputValue}
      onValueChange={(nextValue) => {
        const normalized = nextValue ?? ""
        if (!isControlled) setUncontrolledValue(normalized)
        const option = normalized ? getOption(normalized) : undefined
        if (option) setKnownSelection(option)
        onValueChange?.(normalized)
      }}
      onQueryChange={(text, details) => {
        const typed =
          details.reason === "input-change" ||
          details.reason === "clear-press" ||
          (details.reason === "imperative" && text !== "" && (text === restored.current || text === customValue))
        if (typed) onQueryChange?.(text)
        setQuery(typed ? text : "")
      }}
      allowCustomValue={allowCustomValue}
      onOpenChange={(open, details) => {
        // A text kept as the value opens as one being typed (the list shows what bears it, and offers its creation),
        // unless typing is what opens it.
        if (open && customValue && !query && details.reason !== "input-change") controller.setQuery(customValue)
        // UI SDK keeps a typed text as the value whenever the list closes, its Escape-like closes included (Escape in
        // the field or in the list, Alt+ArrowUp). Those are a way out, not a choice: with the text emptied first, the
        // list closes as after an erasure, which puts the value back. UI SDK calls this before it settles the text.
        if (!open && details.reason === "escape-key" && allowCustomValue) controller.setQuery("")
      }}
      itemToLabel={(itemValue) => getOption(itemValue)?.label ?? (allowCustomValue ? itemValue : "")}
      filter={(item, text) => {
        const option = getOption(item.value)
        return option ? matchesComboboxOption(option, text, { ignoreSpaces }) : false
      }}
      status={isLoading ? "loading" : "idle"}
      announcement={(change) => {
        if (change.type !== "results") return null
        if (change.loading) return loadingMessage
        if (change.count === 0) return creatable === null ? emptyMessage : null
        return `${change.count} résultat${change.count > 1 ? "s" : ""}`
      }}
      name={name}
      required={required}
      disabled={disabled}
    >
      <div data-slot="combobox" className={cn("relative w-full min-w-0", className)}>
        <ComboboxPrimitive.ComboboxInput
          id={id}
          placeholder={placeholder}
          maxLength={maxLength}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          aria-describedby={ariaDescribedBy}
          aria-invalid={ariaInvalid || undefined}
          className={cn(controlSurface, controlSizes[size], "w-full pr-12", inputClassName)}
        />
        <ComboboxPrimitive.ComboboxTrigger
          aria-label="Afficher les suggestions"
          className="absolute top-1/2 right-1.5 flex size-7 -translate-y-1/2 items-center justify-center rounded-control text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
        >
          {isLoading ? (
            <Loader2Icon aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
          ) : (
            <ChevronDownIcon aria-hidden="true" className="size-4" />
          )}
        </ComboboxPrimitive.ComboboxTrigger>
      </div>

      {/* UI SDK opens the list in the top layer: no z-index. */}
      <ComboboxPrimitive.ComboboxContent
        sideOffset={4}
        className="max-h-[min(var(--available-height),18rem)] w-(--anchor-width) max-w-(--available-width) origin-(--transform-origin) overflow-y-auto overscroll-contain rounded-control border border-border bg-popover p-1 text-popover-foreground shadow-dropdown duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 motion-reduce:animate-none"
      >
        <ComboboxPrimitive.ComboboxStatus className="px-4 py-2 text-sm text-muted-foreground empty:hidden">
          {isLoading ? loadingMessage : null}
        </ComboboxPrimitive.ComboboxStatus>
        <ComboboxPrimitive.ComboboxEmpty className="px-4 py-2 text-sm text-muted-foreground empty:hidden">
          {(state) => (state.empty && !isLoading && creatable === null ? emptyMessage : null)}
        </ComboboxPrimitive.ComboboxEmpty>
        <ComboboxPrimitive.ComboboxList className="outline-none">
          {(state) => (
            <>
              {(state.items as ComboboxItemData[]).map((item) => {
                const option = getOption(item.value)
                return (
                  <ComboboxPrimitive.ComboboxItem
                    key={item.value}
                    value={item.value}
                    label={option?.label ?? item.value}
                    disabled={option?.disabled}
                    className="relative flex cursor-default items-center gap-2 rounded-control py-2 pr-8 pl-4 text-sm text-foreground outline-none select-none pointer-coarse:min-h-11 data-[disabled]:pointer-events-none data-[disabled]:text-subtle-foreground data-[highlighted]:bg-muted data-[selected]:font-medium"
                  >
                    <span className="min-w-0 flex-1 break-words">{option?.label ?? item.value}</span>
                    <ComboboxPrimitive.ComboboxItemIndicator className="absolute right-2 flex size-4 items-center justify-center text-primary">
                      <CheckIcon aria-hidden="true" className="size-4" />
                    </ComboboxPrimitive.ComboboxItemIndicator>
                  </ComboboxPrimitive.ComboboxItem>
                )
              })}
              {/* Ours decides when the entry shows (labels and keywords, whatever the case and accents, and the spaces with
                  `ignoreSpaces`); UI SDK runs it. */}
              {creatable === null ? null : (
                <ComboboxPrimitive.ComboboxCreate
                  onCreate={() => {
                    onCreate?.(creatable)
                    setQuery("")
                  }}
                  className="relative flex cursor-default items-center gap-2 rounded-control py-2 pr-4 pl-4 text-sm font-medium text-primary outline-none select-none pointer-coarse:min-h-11 data-[highlighted]:bg-muted"
                >
                  <PlusIcon aria-hidden="true" className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1 break-words">{createLabel(creatable)}</span>
                </ComboboxPrimitive.ComboboxCreate>
              )}
            </>
          )}
        </ComboboxPrimitive.ComboboxList>
      </ComboboxPrimitive.ComboboxContent>
    </ComboboxPrimitive.Combobox>
  )
}

export { Combobox, matchesComboboxOption, type ComboboxMatchOptions, type ComboboxOption, type ComboboxProps }
