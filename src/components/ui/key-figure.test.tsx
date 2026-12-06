import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { KeyFigure } from "@/components/ui/key-figure"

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
