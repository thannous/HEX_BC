import { describe, expect, it } from "vitest";

import { roomAskStep, type RoomAskSheet } from "@/components/takeoff/review/useRoomAskOnArrival";

const ready: RoomAskSheet = { read: true, failed: false, takesRoom: true, drawn: true, free: true };

describe("roomAskStep", () => {
  it("says nothing when no room was asked for", () => {
    expect(roomAskStep(false, ready)).toBeNull();
  });

  it("waits for the reading, and drops the ask when it failed", () => {
    expect(roomAskStep(true, { ...ready, read: false })).toBe("wait");
    expect(roomAskStep(true, { ...ready, read: false, failed: true })).toBe("drop");
  });

  it("drops the ask on a sheet that takes no room, drawn or not", () => {
    expect(roomAskStep(true, { ...ready, takesRoom: false })).toBe("drop");
    expect(roomAskStep(true, { ...ready, takesRoom: false, drawn: false })).toBe("drop");
  });

  it("waits for the plan to be drawn, then arms", () => {
    expect(roomAskStep(true, { ...ready, drawn: false })).toBe("wait");
    expect(roomAskStep(true, ready)).toBe("arm");
  });

  it("drops the ask while another task holds the plan", () => {
    expect(roomAskStep(true, { ...ready, free: false })).toBe("drop");
  });
});
