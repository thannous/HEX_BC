import { IN_FILTER_CHUNK_SIZE } from "./in-chunks";

export type CompleteRowsResult<Row, ErrorType> = {
  data: Row[] | null;
  error: ErrorType | null;
  count?: number | null;
};
export type CompleteRowsQuery<Row, ErrorType> = PromiseLike<CompleteRowsResult<Row, ErrorType>> & {
  order(column: string, options?: { ascending?: boolean }): CompleteRowsQuery<Row, ErrorType>;
  range(from: number, to: number): CompleteRowsQuery<Row, ErrorType>;
};
type ReadOptions = { limit?: number; concurrency?: 1 | 4; pageSize?: 500 | 1000; primaryKey?: string };
export type RowOrder = { column: string; ascending?: boolean; nullsFirst?: boolean };
const PAGE_SIZE = 500;
const IN_FILTER_ENCODED_BUDGET = 6000;

/** For SELECT only. Require count:exact and the row's primary key in the projection.
 * Concurrency > 1 requires a fresh builder from every createQuery invocation. */
export async function readAllRows<Row, ErrorType>(
  createQuery: () => CompleteRowsQuery<Row, ErrorType>,
  options: ReadOptions = {},
): Promise<CompleteRowsResult<Row, ErrorType>> {
  const limit = options.limit ?? Infinity;
  if (limit !== Infinity && (!Number.isSafeInteger(limit) || limit < 1)) throw new Error("Limite de lecture invalide.");
  const concurrency = options.concurrency ?? 1;
  if (concurrency !== 1 && concurrency !== 4) throw new Error("Concurrence de lecture invalide.");
  const pageSize = options.pageSize ?? PAGE_SIZE;
  if (pageSize !== 500 && pageSize !== 1000) throw new Error("Taille de page invalide.");
  const primaryKey = options.primaryKey ?? "id";
  const query = createQuery().order(primaryKey, { ascending: true });
  const rows: Row[] = [];
  const ids = new Set<string | number>();
  let expectedCount: number | null = null;
  for (let offset = 0; offset < limit;) {
    const total = expectedCount === null ? Math.min(pageSize, limit) : Math.min(expectedCount, limit);
    const offsets: number[] = Array.from({ length: expectedCount === null ? 1 : concurrency }, (_, index) => offset + index * pageSize)
      .filter(start => start < total);
    const pages = await Promise.all(offsets.map(async start => {
      const end = Math.min(start + pageSize, limit) - 1;
      const pageQuery = concurrency === 1 || start === 0 ? query : createQuery().order(primaryKey, { ascending: true });
      return { start, end, result: await pageQuery.range(start, end) };
    }));
    for (const { start, end, result: { data, error, count } } of pages) {
      if (error) return { data: null, error, count: null };
      if (count == null || !Number.isSafeInteger(count) || count < 0 ||
        (expectedCount !== null && count !== expectedCount)) {
        throw new Error("Lecture incomplète ou modifiée : compte des lignes incohérent.");
      }
      expectedCount = count;
      const batch = data ?? [];
      for (const row of batch) {
        const id = (row as Record<string, unknown>)[primaryKey];
        if ((typeof id !== "string" && typeof id !== "number") || ids.has(id)) {
          throw new Error("Lecture incomplète ou modifiée : identités des lignes incohérentes.");
        }
        ids.add(id);
        rows.push(row);
      }
      const expected = Math.min(count, limit);
      if (rows.length > expected || batch.length > end - start + 1) {
        throw new Error("Lecture incomplète ou modifiée : trop de lignes reçues.");
      }
      if (rows.length === expected) return { data: rows, error: null, count: expectedCount };
      if (batch.length < end - start + 1) {
        throw new Error("Lecture incomplète : une page de résultats est tronquée.");
      }
    }
    offset += offsets.length * pageSize;
  }
  throw new Error("Lecture incomplète des lignes.");
}

/** Bound IN URLs as well as the number of children returned by each filter. */
export async function readAllRowsInChunks<Row, ErrorType>(
  values: readonly string[],
  createQuery: (chunk: string[]) => CompleteRowsQuery<Row, ErrorType>,
  options: { order?: readonly RowOrder[]; concurrency?: number; primaryKey?: string } = {},
): Promise<CompleteRowsResult<Row, ErrorType>> {
  const unique = [...new Set(values)];
  const chunks: string[][] = [];
  for (let start = 0; start < unique.length;) {
    const chunk: string[] = [];
    let encodedLength = 0;
    while (start < unique.length && chunk.length < IN_FILTER_CHUNK_SIZE) {
      const value = unique[start];
      const length = encodeURIComponent(JSON.stringify(value)).length + 3;
      if (length > IN_FILTER_ENCODED_BUDGET) throw new Error("Valeur de filtre trop longue.");
      if (encodedLength + length > IN_FILTER_ENCODED_BUDGET) break;
      chunk.push(value);
      encodedLength += length;
      start++;
    }
    chunks.push(chunk);
  }

  const rows: Row[] = [];
  let count = 0;
  if (chunks.length > 0) {
    const concurrency = Math.max(1, Math.min(options.concurrency ?? 4, chunks.length));
    const chunkResults: Array<{ data: Row[]; count: number }> = new Array(chunks.length);
    let nextIndex = 0;
    let firstErrorIndex = Number.POSITIVE_INFINITY;
    let firstError: ErrorType | null = null;

    const worker = async () => {
      while (true) {
        if (firstError !== null) return;
        const chunkIndex = nextIndex;
        if (chunkIndex >= chunks.length) return;
        nextIndex += 1;
        const result = await readAllRows(() => createQuery(chunks[chunkIndex]), { primaryKey: options.primaryKey });
        if (result.error) {
          if (chunkIndex < firstErrorIndex) {
            firstErrorIndex = chunkIndex;
            firstError = result.error;
          }
          return;
        }
        chunkResults[chunkIndex] = { data: result.data ?? [], count: result.count ?? 0 };
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    if (firstError !== null) return { data: null, error: firstError, count: null };

    for (const chunkResult of chunkResults) {
      for (const row of chunkResult.data) rows.push(row);
      count += chunkResult.count;
    }
  }
  // Each row must belong to exactly one input bucket (PK or a scalar foreign key).
  const primaryKey = options.primaryKey ?? "id";
  if (new Set(rows.map(row => (row as Record<string, unknown>)[primaryKey])).size !== rows.length) {
    throw new Error("Lecture incomplète ou modifiée : lignes dupliquées entre lots.");
  }
  if (options.order?.length) {
    rows.sort((left, right) => {
      for (const order of [...options.order!, { column: primaryKey, ascending: true }]) {
        const a = (left as Record<string, unknown>)[order.column];
        const b = (right as Record<string, unknown>)[order.column];
        if (a === b) continue;
        const ascending = order.ascending !== false;
        const nullsFirst = order.nullsFirst ?? !ascending;
        if (a == null) return nullsFirst ? -1 : 1;
        if (b == null) return nullsFirst ? 1 : -1;
        const comparison = a < b ? -1 : a > b ? 1 : 0;
        if (comparison) return ascending ? comparison : -comparison;
      }
      return 0;
    });
  }
  return { data: rows, error: null, count };
}
