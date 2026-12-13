/**
 * Runs `work` over `items` with at most `limit` calls in flight, and answers every result in the order of the items. `work` is expected not to reject (give it a try and catch and return a result
 * value); if one does, the rest still run and the first rejection is thrown after they settle, so a failure never leaves work half started. Bounded concurrency is what keeps a bulk edit or a rollup read
 * from opening hundreds of connections to the Hub at once.
 */
export async function mapLimit<T, R>(items: readonly T[], limit: number, work: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failure: { readonly error: unknown } | null = null;
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      try {
        results[index] = await work(items[index] as T, index);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane));
  if (failure !== null) throw (failure as { error: unknown }).error;
  return results;
}
