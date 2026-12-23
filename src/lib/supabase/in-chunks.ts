/**
 * A PostgREST `in.(…)` filter travels in the request URL. Gateways cap request
 * headers (the Supabase native gateway answers 431 above about 16 KB, roughly
 * 430 UUIDs), so a filter built from every line of a large estimate must be
 * read in bounded chunks: 150 UUIDs (39 bytes each once encoded) keep the URL
 * around 6 KB.
 */
export const IN_FILTER_CHUNK_SIZE = 150;
const DEFAULT_CHUNK_CONCURRENCY = 4;

/** Consecutive slices of `values`, each of `size` at most. */
export function chunk<T>(values: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(values.length / size) }, (_, index) => values.slice(index * size, (index + 1) * size));
}

/**
 * Runs `select` across chunks of `values` with bounded concurrency (default 4)
 * and concatenates rows in deterministic chunk order. The first error stops
 * scheduling further chunks and is returned with no rows, as a single failed
 * request would be.
 */
export async function selectInChunks<Row, ErrorType>(
  values: readonly string[],
  select: (chunk: string[]) => PromiseLike<{ data: Row[] | null; error: ErrorType | null }>,
  options?: { concurrency?: number }
): Promise<{ data: Row[]; error: ErrorType | null }> {
  if (values.length === 0) return { data: [], error: null };
  if (values.length <= IN_FILTER_CHUNK_SIZE) {
    const { data, error } = await select(values.slice());
    if (error) return { data: [], error };
    return { data: data ?? [], error: null };
  }

  const chunks = chunk(values, IN_FILTER_CHUNK_SIZE);
  const concurrency = Math.max(1, Math.min(options?.concurrency ?? DEFAULT_CHUNK_CONCURRENCY, chunks.length));
  const results: Array<Row[]> = new Array(chunks.length);
  let nextIndex = 0;
  let firstErrorIndex = Number.POSITIVE_INFINITY;
  let firstError: ErrorType | null = null;

  async function worker() {
    while (true) {
      if (firstError !== null) return;
      const chunkIndex = nextIndex;
      if (chunkIndex >= chunks.length) return;
      nextIndex += 1;
      const { data, error } = await select(chunks[chunkIndex]);
      if (error) {
        if (chunkIndex < firstErrorIndex) {
          firstErrorIndex = chunkIndex;
          firstError = error;
        }
        return;
      }
      results[chunkIndex] = data ?? [];
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  if (firstError !== null) return { data: [], error: firstError };

  const rows: Row[] = [];
  for (const chunkRows of results) {
    for (const row of chunkRows) rows.push(row);
  }
  return { data: rows, error: null };
}
