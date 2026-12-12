import type { NativeUi } from "../native-ui";
import { readOwnedEntries } from "../item-table-support";
import { contact, reading, type Contact, type Reading } from "./checks";

import { installRecorder } from "./recorder";

export async function watchPlan(ui: NativeUi, guided: boolean) {
  await ui.browser.evaluate(installRecorder, guided);
}

export async function recorded(ui: NativeUi, field: "points" | "label"): Promise<Contact[]> {
  const values = await ui.browser.evaluate(
    (key) => document.getElementById("army-plan-gestures")?.dataset[key] ?? "[]",
    field,
  );
  return contact.array().max(32).parse(JSON.parse(values));
}

export async function guideLabel(ui: NativeUi) {
  await ui.browser.evaluate(() => {
    document.getElementById("army-plan-gestures")!.textContent = "Plan fictif · Touchez la feuille pour placer la remarque";
    return true;
  });
}

// Read the rendered SVG and the same paper the user sees, independent of the application's state.
// Draft coordinates are CSS pixels, saved coordinates use the SVG's PDF viewBox. Ignore the floating tip.
export async function inspect(ui: NativeUi, projectId: string, items: string[], probe?: Contact): Promise<Reading> {
  const view = await ui.browser.evaluate(
    async ({ items, probe }) => {
      await document.fonts.ready;
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const find = (id: string) => document.querySelector<HTMLElement>('[data-testid="' + id + '"]');
      const page = document.querySelector<HTMLSelectElement>("#poste-detail-page");
      const hand = find("mesures-main-calque");
      const annotations = find("annotations-feuille");
      if (!annotations || !page) throw new Error("Feuille absente");
      const box = (e: Element) => {
        const { x, y, width: w, height: h } = e.getBoundingClientRect();
        return { x, y, w, h };
      };
      const sheet = box(annotations);
      const angle = (el: HTMLElement) => {
        const transform = new DOMMatrixReadOnly(getComputedStyle(el).transform);
        return Math.round((Math.atan2(transform.b, transform.a) * 180) / Math.PI);
      };
      const marks = Array.from(annotations.querySelectorAll<HTMLElement>("[data-annotation]")).map((el) => ({
        id: el.dataset.annotation!,
        kind: el.dataset.kind!,
        box: box(el),
        selected: el.hasAttribute("data-annotation-selected"),
        angle: angle(el),
      }));
      const traces = hand?.querySelector("[data-plan-traces]");
      const chip = traces?.querySelector("[data-side]");
      const scale =
        chip
          ?.querySelector("span")
          ?.textContent?.replace(/^\s*·\s*/, "")
          .trim() ?? "";
      const paths = (svg?: SVGSVGElement | null) =>
        Array.from(svg?.querySelectorAll<SVGPolylineElement>("g > polyline:last-of-type") ?? []).map((line) =>
          Array.from(line.points).map((p) => ({
            x: (p.x * 1000) / (svg!.viewBox.baseVal.width || svg!.width.baseVal.value),
            y: (p.y * 700) / (svg!.viewBox.baseVal.height || svg!.height.baseVal.value),
          })),
        );
      const surface = find("mesures-main-surface");
      const laid = Number(surface?.getAttribute("aria-label")?.match(/(\d+) point/)?.[1] ?? 0);
      const draft = paths(traces?.querySelector<SVGSVGElement>("svg:not([viewBox])"))[0]?.slice(0, laid) ?? [];
      const saved = paths(traces?.querySelector<SVGSVGElement>("svg[viewBox]"));
      const length = (chip?.textContent ?? "").match(/\d+[,.]\d{2}\s*m/)?.[0]?.replace(/\s+/g, " ") ?? "";
      const palette = find("annotations-palette");
      let hit = null;
      if (probe) {
        const x = sheet.x + probe.x * sheet.w,
          y = sheet.y + probe.y * sheet.h;
        const target = document.elementFromPoint(x, y);
        const what = target?.closest("[data-plan-note]")
          ? "note"
          : target?.closest('[data-kind="note"]')
            ? "note"
            : target && annotations.contains(target)
              ? "annotations"
              : (target?.closest("[data-testid]")?.getAttribute("data-testid") ?? "hors plan");
        hit = { x, y, target: what };
      }
      const poste = items.indexOf(new URL(location.href).searchParams.get("poste") ?? "");
      return {
        sheet,
        page: Number(page.value),
        poste,
        viewport: { x: 0, y: 0, w: innerWidth, h: innerHeight },
        tool: annotations.dataset.tool ?? hand?.dataset.tool ?? "aucun",
        palette: palette ? box(palette) : null,
        marks,
        hit,
        draft,
        saved,
        length,
        scale,
      };
    },
    { items, probe: probe ?? null },
  );
  return reading.parse({ ...view, retained: (await readOwnedEntries(projectId)).length });
}
