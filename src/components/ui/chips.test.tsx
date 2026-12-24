import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useState } from "react"
import { describe, expect, it, vi } from "vitest"

import { Chip, ChipRow, ChoiceChips } from "@/components/ui/chips"

const UNITS = [{ value: "u", label: "u" }, { value: "m", label: "m" }, { value: "ens", label: "ens" }]

function Unit({ initial }: { initial: string | null }) {
  const [value, setValue] = useState(initial)
  return <ChoiceChips label="Unité" options={UNITS} value={value} onValueChange={setValue} />
}

describe("ChoiceChips", () => {
  it("presses none until one is chosen, then keeps one pressed", async () => {
    const user = userEvent.setup()
    render(<Unit initial={null} />)
    const group = screen.getByRole("group", { name: "Unité" })
    expect(group).toBeVisible()
    for (const option of UNITS) expect(screen.getByRole("button", { name: option.label })).toHaveAttribute("aria-pressed", "false")
    await user.click(screen.getByRole("button", { name: "m" }))
    expect(screen.getByRole("button", { name: "m" })).toHaveAttribute("aria-pressed", "true")
    await user.click(screen.getByRole("button", { name: "m" }))
    expect(screen.getByRole("button", { name: "m" })).toHaveAttribute("aria-pressed", "true")
    await user.click(screen.getByRole("button", { name: "ens" }))
    expect(screen.getByRole("button", { name: "ens" })).toHaveAttribute("aria-pressed", "true")
    expect(screen.getByRole("button", { name: "m" })).toHaveAttribute("aria-pressed", "false")
  })

  it("filters a list by one view, each with its count", async () => {
    const user = userEvent.setup()
    const change = vi.fn()
    render(<ChoiceChips variant="filter" label="Afficher" value="all" onValueChange={change}
      options={[{ value: "all", label: "Tous", count: 20 }, { value: "open", label: "À relire", count: 0 }]} />)
    expect(screen.getByRole("button", { name: "Tous 20" })).toHaveAttribute("aria-pressed", "true")
    await user.click(screen.getByRole("button", { name: "À relire 0" }))
    expect(change).toHaveBeenCalledWith("open")
  })

  it("chooses nothing while disabled", async () => {
    const user = userEvent.setup()
    const change = vi.fn()
    render(<ChoiceChips label="Unité" options={UNITS} value="u" onValueChange={change} disabled />)
    await user.click(screen.getByRole("button", { name: "m" }))
    expect(change).not.toHaveBeenCalled()
  })
})

describe("Chip", () => {
  it("acts at once, in a named row, and never submits a form", async () => {
    const user = userEvent.setup()
    const act = vi.fn()
    const submit = vi.fn((event: React.FormEvent) => event.preventDefault())
    render(<form onSubmit={submit}><ChipRow label="Motif"><Chip onClick={act}>Hors de mon lot</Chip></ChipRow></form>)
    await user.click(screen.getByRole("group", { name: "Motif" }).querySelector("button")!)
    expect(act).toHaveBeenCalledOnce()
    expect(submit).not.toHaveBeenCalled()
  })

  it("reads its count after its label, and says it is still being counted", () => {
    const { rerender } = render(<Chip variant="filter" count={2076} aria-pressed={false}>Brouillons</Chip>)
    expect(screen.getByRole("button", { name: /^Brouillons 2\s076$/ })).toHaveAttribute("aria-pressed", "false")
    rerender(<Chip variant="filter" count={null} aria-pressed>Brouillons</Chip>)
    expect(screen.getByRole("button", { name: "Brouillons …" })).toHaveAttribute("aria-pressed", "true")
  })
})
