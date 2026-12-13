import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import { DpgfPostNumber } from "./DpgfPostNumber";

it("preserves the tender number including leading zeroes", () => {
  render(<DpgfPostNumber sourceMetadata={{ dpgf_number: "06.03", supplier_reference: "PVC-A" }} />);
  expect(screen.getByTitle("Poste DPGF 06.03")).toHaveTextContent("Poste DPGF 06.03");
  expect(screen.queryByText("PVC-A")).toBeNull();
});

it.each([null, {}, { supplier_reference: "06.03" }, { dpgf_number: 603 }, { dpgf_number: " " }])(
  "omits the badge without an imported text number (%j)",
  sourceMetadata => {
    const { container } = render(<DpgfPostNumber sourceMetadata={sourceMetadata} />);
    expect(container).toBeEmptyDOMElement();
  },
);
