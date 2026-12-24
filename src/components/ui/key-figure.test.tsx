import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { InfoPopover } from "@/components/ui/info-popover"
import { KeyFigure } from "@/components/ui/key-figure"
import { KeyFigureGrid } from "@/components/ui/key-figure-grid"

// Fictional figures of a fictional affaire.

const figure = (container: HTMLElement) => container.querySelector("[data-slot=key-figure]")

describe("KeyFigure without a figure", () => {
  it("shows a dash with its unit beside it, and says it is empty", () => {
    const { container } = render(<KeyFigure size="atelier" value={null} unit="m" note="À vérifier" />)
    expect(screen.getByText("—")).toBeVisible()
    expect(screen.getByText("m")).toBeVisible()
    expect(screen.getByText("À vérifier")).toBeVisible()
    expect(figure(container)).toHaveAttribute("data-empty")
  })

  it("reads a dash given as the value as the same empty figure", () => {
    const { container } = render(<KeyFigure value="—" unit="u" />)
    expect(figure(container)).toHaveAttribute("data-empty")
    expect(screen.getByText("—")).toBeVisible()
  })

  it("tells no state when empty, whatever tone it is given", () => {
    const { container } = render(<KeyFigure value={null} tone="danger" />)
    expect(figure(container)).not.toHaveAttribute("data-tone")
  })

  it("keeps a zero as a figure", () => {
    const { container } = render(<KeyFigure value="0" unit="u" tone="warning" />)
    expect(figure(container)).not.toHaveAttribute("data-empty")
    expect(figure(container)).toHaveAttribute("data-tone", "warning")
    expect(screen.getByText("0")).toBeVisible()
  })
})

describe("KeyFigure as a term and its value", () => {
  it("is one list in a grid, and its own list alone", () => {
    const { rerender } = render(
      <KeyFigureGrid framed label="Indicateurs clés">
        <KeyFigure label="Affaires actives" value="12" note="dont 3 en étude" />
        <KeyFigure label="Dossiers critiques" value="2" tone="danger" />
      </KeyFigureGrid>,
    )
    const list = screen.getByLabelText("Indicateurs clés")
    expect(list.tagName).toBe("DL")
    expect(list.querySelector("dl")).toBeNull()
    expect(screen.getAllByRole("term").map((term) => term.textContent)).toEqual(["Affaires actives", "Dossiers critiques"])
    expect(screen.getAllByRole("definition").map((value) => value.textContent)).toEqual(["12", "dont 3 en étude", "2"])

    rerender(<KeyFigure label="Total HT" value="4 200,00 €" />)
    expect(screen.getByRole("term")).toHaveTextContent("Total HT")
    expect(screen.getByRole("definition").closest("dl")).not.toBeNull()
  })

  it("filters at a click, its help opening apart", async () => {
    const onClick = vi.fn()
    render(<KeyFigure label="Encaissé" value="800 €" onClick={onClick}
      help={<InfoPopover size="sm" label="Aide : encaissé" title="Encaissé">Somme des règlements reçus.</InfoPopover>} />)
    await userEvent.click(screen.getByRole("button", { name: "Aide : encaissé" }))
    expect(await screen.findByText("Somme des règlements reçus.")).toBeVisible()
    expect(onClick).not.toHaveBeenCalled()
    const figureButton = screen.getByRole("button", { name: "Encaissé" })
    expect(figureButton).toHaveAccessibleDescription("800 €")
    await userEvent.click(figureButton)
    expect(onClick).toHaveBeenCalledOnce()
  })
})
