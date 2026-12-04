import { describe, expect, it } from "vitest";

import { reviewItemListTemplate } from "./item-list-template-application";
import { templatePosteDrafts, type PosteTemplate } from "./plumbing-template";
import { createPosteRevision } from "./poste-list";

const scope = { tenantId: "company", projectId: "affaire" };
const pipe = (id: string, label = "Bouclage", expectedUnit = "m", network = "ECS") => ({
  id, definition: { label, expectedUnit, measurementBasis: "Suivant l’axe", qualifiers: { network } },
});
const template = (id: string, lines: ReturnType<typeof pipe>[], version = 1): PosteTemplate => ({
  id, title: id, version, families: [{ id: "reseaux", title: "Réseaux", lines }],
});

describe("an additive template review", () => {
  it("reserves the known source before comparing an identical new line", () => {
    const current = createPosteRevision(scope, templatePosteDrafts(template("entreprise", [pipe("existant")])));
    const next = template("entreprise", [pipe("nouveau"), pipe("existant")], 2);
    const reviewed = reviewItemListTemplate(scope, current, next);
    const lines = reviewed.sections[0].lines;
    expect(lines.map(({ change }) => change)).toEqual(["added", "retained"]);
    expect(reviewed.revision.items[0]).toEqual(current.items[0]);
    expect(reviewed.revision.items[1].id).not.toBe(current.items[0].id);
    expect(reviewed.revision.items[1].origin).toMatchObject({ lineId: "nouveau" });
    expect(reviewed.revision.items).toHaveLength(2);
  });

  it.each([[1, 2], [2, 1]])("keeps all origins when %i old and %i new occurrences are equivalent", (oldCount, newCount) => {
    const current = createPosteRevision(scope,
      templatePosteDrafts(template("entreprise", Array.from({ length: oldCount }, (_, index) => pipe(`existant-${index}`)))));
    const incoming = template("personnel", Array.from({ length: newCount }, (_, index) => pipe(`copie-${index}`)));
    const reviewed = reviewItemListTemplate(scope, current, incoming);
    expect(reviewed.sections[0].lines).toMatchObject(Array.from({ length: newCount }, () => ({
      change: "added", ambiguous_match: true,
    })));
    expect(reviewed.revision.items.slice(0, oldCount)).toEqual(current.items);
    expect(new Set(reviewed.revision.items.map(({ id }) => id)).size).toBe(oldCount + newCount);
    expect(reviewed.revision.acceptedSources).toBeUndefined();
  });

  it("reports a changed unit and designation for the same source while retaining its old facts", () => {
    const current = createPosteRevision(scope, templatePosteDrafts(template("entreprise", [pipe("ecs")])));
    const reviewed = reviewItemListTemplate(scope, current, template("entreprise", [pipe("ecs", "Retour ECS", "u")], 2));
    expect(reviewed.sections[0].lines).toEqual([{
      label: "Retour ECS", unit: "u", change: "unit_conflict", current_unit: "m", current_label: "Bouclage",
    }]);
    expect(reviewed.revision.items).toEqual(current.items);
  });

  it("adds a similarly named poste when its measurement definition differs", () => {
    const current = createPosteRevision(scope, templatePosteDrafts(template("entreprise", [pipe("ecs")])));
    const reviewed = reviewItemListTemplate(scope, current, template("personnel", [pipe("ef", "Bouclage", "m", "EF")]));
    expect(reviewed.sections[0].lines).toEqual([{ label: "Bouclage", unit: "m", change: "added" }]);
    expect(reviewed.revision.items[0]).toEqual(current.items[0]);
    expect(reviewed.revision.items[1]).toMatchObject({ qualifiers: { network: "EF" } });
    expect(reviewed.revision.items[1].id).not.toBe(current.items[0].id);
  });
});
