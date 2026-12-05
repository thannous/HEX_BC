import { describe, expect, it } from "vitest";
import { cn } from "@/lib/utils";

describe("cn", () => {
  it("keeps a caller's padding over a spacing role", () => {
    expect(cn("p-card", "p-0")).toBe("p-0");
    expect(cn("px-card py-section-y", "px-4")).toBe("py-section-y px-4");
    expect(cn("px-cell-x", "px-cell-edge")).toBe("px-cell-edge");
  });

  it("dedupes the brand radii", () => {
    expect(cn("rounded-tag", "rounded-full")).toBe("rounded-full");
    expect(cn("rounded-card", "rounded-control")).toBe("rounded-control");
    expect(cn("rounded-bl-control", "rounded-bl-none")).toBe("rounded-bl-none");
  });

  it("keeps the meta size next to a text colour", () => {
    expect(cn("text-micro", "text-muted-foreground")).toBe("text-micro text-muted-foreground");
  });
});
