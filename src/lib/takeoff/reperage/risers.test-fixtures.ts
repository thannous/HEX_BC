import type { VerticalLevel } from "../vertical-register";
import { pointsToMetres } from "../vectors/geometry";
import type { LocatedPassage } from "./chain-passages";

// A fictional building: basement, ground floor, one storey, 3 m, 4 m and 2.80 m high, nothing above the storey.
const ALTITUDES = [97, 100, 104];
export const stack = (altitudes: readonly (number | null)[] = ALTITUDES): VerticalLevel[] =>
  altitudes.map((altitude_m, rank) => ({
    id: "l" + rank,
    building: "",
    level: ["SS1", "RDC", "R+1", "R+2"][rank],
    rank,
    altitude_m,
    altitude_nature: "fini",
    altitude_datum: "NGF",
  }));
/** A circle this many metres along the sheet, with its tags (« ud »: above and below). */
export const circle = (rank: number, metres: number, tags: string, over: Partial<LocatedPassage> = {}, sheet = "s"): LocatedPassage =>
  ({
    kind: "circle",
    nature: "EU",
    number: null,
    diameter: "DN 100",
    material: "FONTE",
    up: tags.includes("u"),
    down: tags.includes("d"),
    framePoint: { x: metres / pointsToMetres(1, 50), y: 0 },
    level: { id: "l" + rank, building: "", level: stack()[rank].level, rank, plans: [] },
    calage: { source_kind: "plan_file", source_id: sheet + rank, content_hash: "", page: 1 },
    ...over,
  }) as LocatedPassage;
