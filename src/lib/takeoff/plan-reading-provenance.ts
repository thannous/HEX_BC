import { asRecord, UUID_PATTERN } from "@/lib/value-guards";

export type ReadingFile = { id: string; name: string | null; pages: number[] };
export type PlanAnchor = { id: string; name: string | null };
type Trace = { plan_file_id: string | null; source_file_name: string | null };

export function manifestReadingFiles(value: unknown): ReadingFile[] {
  return (Array.isArray(value) ? value : []).flatMap((entry) => {
    const plan = asRecord(entry);
    if (typeof plan?.plan_file_id !== "string" || !UUID_PATTERN.test(plan.plan_file_id)) return [];
    return [
      {
        id: plan.plan_file_id,
        name: typeof plan.name === "string" ? plan.name : null,
        pages: Array.isArray(plan.pages) ? plan.pages.filter((p): p is number => Number.isInteger(p)) : [],
      },
    ];
  });
}

export function tracedReadingFiles(traces: Trace[], files: { id: string; names: string[]; createdAt: string }[], jobCreatedAt: string) {
  const unknown = new Set<string>();
  const found = new Map<string, ReadingFile>();
  for (const trace of traces) {
    let id = trace.plan_file_id;
    const name = trace.source_file_name;
    if (!id && name) {
      const named = files.filter((f) => f.names.includes(name));
      const eligible = named.filter((f) => f.createdAt <= jobCreatedAt);
      if (eligible.length === 1) id = eligible[0].id;
      for (const candidate of named) {
        if (candidate.id !== id) unknown.add(candidate.id);
      }
    }
    if (id && UUID_PATTERN.test(id))
      found.set(id, {
        id,
        name: trace.source_file_name ?? found.get(id)?.name ?? null,
        pages: [],
      });
  }
  return { files: [...found.values()], unknown };
}

export function itemOnReadingFile(item: { metadata?: unknown; source_file_name?: string | null }, file: PlanAnchor) {
  const source = asRecord(asRecord(item.metadata)?.source_document);
  if (source?.plan_file_id) return source.kind === "plan_file" && source.plan_file_id === file.id;
  return !!file.name && item.source_file_name === file.name;
}
