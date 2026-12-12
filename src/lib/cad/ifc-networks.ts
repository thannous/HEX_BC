import { CadReadError } from "./dxf";
import type { Reading } from "./ifc";
import { MAX_IFC_NETWORKS } from "./ifc-selection";
import { refOf, refsOf, textOf } from "./ifc-fields";

export type IfcNetwork = {
  kind: "system" | "none" | "multiple";
  name: string;
  source: string;
  abbreviation?: string;
  predefined?: string;
  /** Separate even two groups with the same name. */
  group?: number;
};

export type IfcNetworks = {
  items: IfcNetwork[];
  /** Element express id → all its network indices, before counting it once in the review row. */
  byElement: Map<number, number[]>;
};

const fields = ["Nom du système", "Abréviation du système", "Type de système", "Classification du système"] as const;
const fieldNames = new Map([
  ["systemname", fields[0]], ["nomdusysteme", fields[0]], ["nomdesysteme", fields[0]],
  ["systemabbreviation", fields[1]], ["abreviationdusysteme", fields[1]], ["abreviationdesysteme", fields[1]],
  ["systemtype", fields[2]], ["typedusysteme", fields[2]], ["typedesysteme", fields[2]],
  ["systemclassification", fields[3]], ["classificationdusysteme", fields[3]], ["classificationdesysteme", fields[3]],
]);
const fieldOf = (name: string) => fieldNames.get(name.normalize("NFD").toLowerCase().replace(/[^a-z]/g, ""));
type Field = typeof fields[number];
type Attributes = Map<Field, Set<string>>;

function single(values?: Set<string>) {
  return values?.size === 1 ? values.values().next().value : undefined;
}

/** A long name must not alias another network sharing its first 200 characters. */
function networkText(field: unknown) {
  const name = textOf(field, 1025);
  if (name.length > 1024) throw new CadReadError("ifc_network_limit");
  return name;
}

/** Read the explicit system properties only. Shared sets must not cause a quadratic expansion. */
function properties({ ids, line, kind, web }: Reading, typeIds: Set<number>) {
  const values = new Map<number, [Field, string]>();
  for (const id of ids(web.IFCPROPERTYSINGLEVALUE, false)) {
    const property = line(id);
    const key = fieldOf(textOf(property?.Name));
    const value = key && networkText(property?.NominalValue);
    if (key && value) values.set(id, [key, value]);
  }
  const attributes = new Map<number, Attributes>();
  if (!values.size) return attributes;
  const sets = new Map<number, number[]>();
  for (const id of ids(web.IFCPROPERTYSET, false)) {
    const refs = refsOf(line(id)?.HasProperties).filter(ref => values.has(ref));
    if (refs.length) sets.set(id, refs);
  }
  let remaining = 2_000_000;
  function apply(element: number, refs: number[]) {
    remaining -= refs.length;
    if (remaining < 0) throw new CadReadError("ifc_network_limit");
    const attrs = attributes.get(element) ?? new Map<Field, Set<string>>();
    for (const ref of refs) {
      const [key, value] = values.get(ref)!;
      const names = attrs.get(key) ?? new Set<string>();
      attrs.set(key, names.add(value));
    }
    attributes.set(element, attrs);
  }
  for (const id of ids(web.IFCRELDEFINESBYPROPERTIES, false)) {
    const relation = line(id);
    const refs = sets.get(refOf(relation?.RelatingPropertyDefinition) ?? 0);
    if (refs) for (const element of refsOf(relation?.RelatedObjects)) apply(element, refs);
  }
  for (const type of typeIds) {
    for (const set of refsOf(line(type)?.HasPropertySets)) {
      const refs = sets.get(set);
      if (refs && kind(set) === web.IFCPROPERTYSET) apply(type, refs);
    }
  }
  return attributes;
}

export function readIfcNetworks(reading: Reading, typeOf: Map<number, number>, typeIds: Set<number>, portsOf: Map<number, number[]>) {
  const { web, line, ids, kind } = reading;
  const systems = new Set(ids(web.IFCSYSTEM, true));
  const groups = new Map<number, Set<number>>();
  for (const id of ids(web.IFCRELASSIGNSTOGROUP, true)) {
    const relation = line(id), system = refOf(relation?.RelatingGroup);
    if (!system || !systems.has(system)) continue;
    for (const ref of refsOf(relation?.RelatedObjects)) {
      const assigned = groups.get(ref) ?? new Set<number>();
      groups.set(ref, assigned.add(system));
    }
  }

  const attrs = properties(reading, typeIds);
  const items: IfcNetwork[] = [];
  const byElement = new Map<number, number[]>();
  const indices = new Map<string, number>();
  const register = (key: string, value: () => IfcNetwork) => {
    const known = indices.get(key);
    if (known !== undefined) return known;
    if (items.length >= MAX_IFC_NETWORKS) throw new CadReadError("ifc_network_limit");
    const index = items.push(value()) - 1;
    indices.set(key, index);
    return index;
  };
  const systemIndex = (id: number) => register(`#${id}`, () => {
    const group = line(id);
    const type = textOf(group?.PredefinedType);
    const predefined = type && type !== "NOTDEFINED" ? type : undefined;
    const name = networkText(group?.Name) || networkText(group?.LongName) || single(attrs.get(id)?.get(fields[0]))
      || predefined || networkText(group?.ObjectType) || `Système IFC #${id}`;
    return {
      kind: "system", group: id, name, predefined,
      source: kind(id) === web.IFCDISTRIBUTIONSYSTEM ? "IfcDistributionSystem" : "IfcSystem",
      abbreviation: single(attrs.get(id)?.get(fields[1])),
    };
  });

  // Instance properties precede type properties. An ordinary ObjectType is a product description.
  function fallback(id: number, element: Record<string, unknown>, abbreviation?: string) {
    for (const info of [attrs.get(id), attrs.get(typeOf.get(id) ?? 0)]) {
      if (!info) continue;
      for (const source of fields) {
        const names = info.get(source);
        if (names?.size) return [...names].map(name => register(JSON.stringify([source, name, abbreviation]), () => ({
          kind: "system", name, source, abbreviation: source === fields[1] ? name : abbreviation,
        })));
      }
    }
    const match = /^([^:=]+)[:=]\s*(.+)$/u.exec(textOf(element.ObjectType, 1025));
    if (!match || fieldOf(match[1]) !== fields[0]) return [];
    if (match[0].length > 1024) throw new CadReadError("ifc_network_limit");
    return [register(JSON.stringify(["ObjectType", match[2], abbreviation]), () => ({ kind: "system", name: match[2], source: "ObjectType" }))];
  }

  const codes = new Map<number, Set<string>>();
  let remaining = 2_000_000;
  function assign(id: number, element: Record<string, unknown>) {
    const abbreviation = single(attrs.get(id)?.get(fields[1]) ?? attrs.get(typeOf.get(id) ?? 0)?.get(fields[1]));
    // A distribution port can be the sole member of a system. Count the host once,
    // preserving distinct assignments at either end for the multiple-networks row.
    const explicit = new Set(groups.get(id));
    for (const port of portsOf.get(id) ?? []) {
      for (const group of groups.get(port) ?? []) {
        if (--remaining < 0) throw new CadReadError("ifc_network_limit");
        explicit.add(group);
      }
    }
    const assigned = explicit.size ? explicit : groups.get(typeOf.get(id) ?? 0);
    const memberships = assigned?.size ? [...assigned].map(systemIndex) : fallback(id, element, abbreviation);
    remaining -= memberships.length;
    if (remaining < 0) throw new CadReadError("ifc_network_limit");
    byElement.set(id, memberships);
    if (!memberships.length) return register("none", () => ({ kind: "none", name: "Sans réseau", source: "À revoir" }));
    if (memberships.length > 1) return register("multiple", () => ({ kind: "multiple", name: "Plusieurs réseaux", source: "À revoir" }));
    const index = memberships[0];
    // Carry a consistent code from the elements when the group supplies none.
    if (abbreviation && items[index].group && !attrs.get(items[index].group!)?.has(fields[1])) {
      const seen = codes.get(index) ?? new Set<string>();
      codes.set(index, seen.add(abbreviation));
      items[index].abbreviation = single(seen);
    }
    return index;
  }
  return { assign, result: { items, byElement } };
}
