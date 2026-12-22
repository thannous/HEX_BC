import { describe, expect, it } from "vitest";

import { estimateEditorRights } from "./editor-rights";

describe("estimateEditorRights", () => {
  it.each([
    ["admin", false], ["engineer", false], ["director", true], ["viewer", true], [null, true],
  ] as const)("opens the editor to consult only for the company roles the server refuses (%s)", (tenant_role, expected) => {
    expect(estimateEditorRights({ role: "buyer", tenant_role }).isConsultationOnly).toBe(expected);
  });

  it("offers the lock and the forced send from the company role, whatever the platform role says", () => {
    expect(estimateEditorRights({ role: "admin", tenant_role: "engineer" }).isCompanyAdmin).toBe(false);
    expect(estimateEditorRights({ role: "buyer", tenant_role: "admin" }).isCompanyAdmin).toBe(true);
  });

  it("shows the journal to both administrators its policy accepts, and to nobody else", () => {
    expect(estimateEditorRights({ role: "admin", tenant_role: "engineer" }).canReadJournal).toBe(true);
    expect(estimateEditorRights({ role: "buyer", tenant_role: "admin" }).canReadJournal).toBe(true);
    expect(estimateEditorRights({ role: "buyer", tenant_role: "director" }).canReadJournal).toBe(false);
  });

  it("decides nothing while the profile is unknown", () => {
    expect(estimateEditorRights(null)).toEqual({
      isConsultationOnly: false, isCompanyAdmin: false, canReadJournal: false,
    });
  });
});
