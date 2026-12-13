import { expect, it } from "vitest";
import { deadlineForInput, deadlineFromInput } from "./submission-deadline";
import { tenderColumns } from "./tender-details";

it.each([
  ["2027-01-22T12:00", "2027-01-22T11:00:00.000Z"],
  ["2027-07-22T12:00", "2027-07-22T10:00:00.000Z"],
])("keeps the same Paris minute when reopening %s", (local, utc) => {
  expect(deadlineFromInput(local)).toEqual(utc);
  expect(deadlineForInput(utc)).toEqual(local);
});

it("rejects invalid and ambiguous Paris wall times", () => {
  for (const invalid of ["2027-03-28T02:30", "2027-10-31T02:30", "2027-02-29T10:30", "2027-02-02"]) {
    expect(deadlineFromInput(invalid)).toBeUndefined();
  }
  expect(deadlineFromInput("")).toBeNull();
});

it("only updates the fields supplied, including explicit removal", () => {
  expect(tenderColumns({ lotName: "  Lot 02 ", projectType: "renovation" })).toEqual({
    lot_name: "Lot 02", project_type: "renovation",
  });
  expect(tenderColumns({ submissionDeadlineAt: null })).toEqual({ submission_deadline_at: null });
  expect(tenderColumns({})).toEqual({});
});
