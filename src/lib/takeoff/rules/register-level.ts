import type { LevelRegistration, RulePage } from "@/lib/takeoff/rules/evaluate";
import { composeTranslations, confirmTranslation, registerPages, translation, type PageAnchors, type Registration } from "@/lib/takeoff/rules/registration";
import type { TakeoffFrameTransform } from "@/lib/takeoff/rules/types";
import { byText } from "@/lib/text/compare";

/**
 * Registers the pages of one level: every two pages are registered when they can be, and pages joined by
 * registrations form a component, in the frame of its first page (job order). Two pages of two components have no
 * common frame. A component of one page is its own frame. `direct`: for two pages registered with each other, what
 * brings the second's metres into the first's frame; two such pages are compared through it, never through a path
 * of registrations by a third page, which may not close.
 */
export function registerLevel(level: string, pages: readonly RulePage[]) {
  const ordered = [...pages].sort((left, right) => left.order - right.order || byText(left.key, right.key));
  const links = new Map<string, Array<{ page: string; dx: number; dy: number }>>(ordered.map((page) => [page.key, []]));
  const outcomes = new Map<string, Registration>();
  for (const [index, reference] of ordered.entries()) {
    for (const page of ordered.slice(index + 1)) {
      const outcome: Registration = reference.anchors && page.anchors
        ? registerPages(reference.anchors, page.anchors) : { status: "unregistered", reason: "no_anchor" };
      outcomes.set(`${reference.key}|${page.key}`, outcome);
      if (outcome.status !== "registered") continue;
      // A link from A to B carries what brings B's metres into A's frame: page + (dx, dy) is in the reference's
      // frame, the reference minus (dx, dy) in the page's.
      links.get(reference.key)?.push({ page: page.key, dx: outcome.dx, dy: outcome.dy });
      links.get(page.key)?.push({ page: reference.key, dx: -outcome.dx, dy: -outcome.dy });
    }
  }
  const transforms = new Map<string, TakeoffFrameTransform | null>();
  const component = new Map<string, string>();
  const registrations: LevelRegistration[] = [];
  for (const root of ordered) {
    if (component.has(root.key)) continue;
    component.set(root.key, root.key);
    transforms.set(root.key, translation(0, 0));
    if ((links.get(root.key) ?? []).length === 0) {
      // A page registered with no other page of its level: why, with the first page it was tried against.
      const reason = ordered.filter((page) => page.key !== root.key).map((page) =>
        outcomes.get(`${root.key}|${page.key}`) ?? outcomes.get(`${page.key}|${root.key}`)).find((entry) => entry !== undefined);
      registrations.push({ level, reference: root.key, page: root.key, registration: reason ?? { status: "unregistered", reason: "no_anchor" } });
      continue;
    }
    registrations.push({ level, reference: root.key, page: root.key, registration: { status: "reference" } });
    // Breadth first from the component's first page: each page in the frame of the page it was reached from.
    const queue = [root.key];
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const from = queue[cursor];
      for (const link of links.get(from) ?? []) {
        if (component.has(link.page)) continue;
        component.set(link.page, root.key);
        transforms.set(link.page, composeTranslations(translation(link.dx, link.dy), transforms.get(from) as TakeoffFrameTransform));
        const [first, second] = [from, link.page].sort((left, right) => ordered.findIndex((page) => page.key === left)
          - ordered.findIndex((page) => page.key === right));
        registrations.push({ level, reference: from, page: link.page, registration: outcomes.get(`${first}|${second}`) as Registration });
        queue.push(link.page);
      }
    }
  }
  const direct = new Map([...links].flatMap(([from, list]) => list.map(({ page, dx, dy }): [string, TakeoffFrameTransform] =>
    [JSON.stringify([from, page]), translation(dx, dy)])));
  return { transforms, component, registrations, direct };
}

/** Pages without lines of a level tried as overviews, in page order (each pair of them costs a registration). */
const OVERVIEWS_MAX = 8;

/**
 * Pairs of pages with lines that registration left in separate components, joined through the level's pages without
 * lines (TI-677: an overview printing both zones' texts). The overviews only propose: the translation composed
 * through them is confirmed on the two pages' own building lines (confirmTranslation), which refines it, so an
 * overview drawn slightly off scale never carries its error over. Pages already in one component keep their own
 * frames. `direct` holds each confirmed pair both ways, as registerLevel's `direct` does.
 */
export function joinThroughOverviews(level: string, linePages: readonly RulePage[], registered: ReturnType<typeof registerLevel>,
  pages: ReadonlyMap<string, RulePage>) {
  const direct = new Map<string, TakeoffFrameTransform>();
  const registrations: LevelRegistration[] = [];
  const anchored = linePages.filter((page) => page.anchors !== null);
  const split = anchored.flatMap((left, index) => anchored.slice(index + 1)
    .filter((right) => registered.component.get(left.key) !== registered.component.get(right.key)).map((right) => [left, right] as const));
  if (split.length === 0) return { direct, registrations };
  const overviews = [...pages.values()].filter((page) => page.level === level && page.anchors !== null
    && !linePages.some((other) => other.key === page.key))
    .sort((left, right) => left.order - right.order || byText(left.key, right.key)).slice(0, OVERVIEWS_MAX);
  if (overviews.length === 0) return { direct, registrations };
  const through = registerLevel(level, [...anchored, ...overviews]);
  for (const [left, right] of split) {
    const [leftFrame, rightFrame] = [through.transforms.get(left.key), through.transforms.get(right.key)];
    if (through.component.get(left.key) !== through.component.get(right.key) || !leftFrame || !rightFrame) continue;
    // Right's metres into left's frame, through the overviews: x_left = x_right + (T_right − T_left).
    const outcome = confirmTranslation(left.anchors as PageAnchors, right.anchors as PageAnchors, rightFrame[4] - leftFrame[4],
      rightFrame[5] - leftFrame[5]);
    registrations.push({ level, reference: left.key, page: right.key, registration: outcome });
    if (outcome.status !== "registered") continue;
    direct.set(JSON.stringify([left.key, right.key]), translation(outcome.dx, outcome.dy));
    direct.set(JSON.stringify([right.key, left.key]), translation(-outcome.dx, -outcome.dy));
  }
  return { direct, registrations };
}
