export type KeysetBatchOptions = { batchSize?: number; concurrency?: number };

export async function processKeysetBatches<T extends { id: string }>(
  load: (afterId: string | undefined, take: number) => Promise<T[]>,
  processItem: (item: T) => Promise<void>,
  options: KeysetBatchOptions = {}
): Promise<number> {
  const batchSize = options.batchSize ?? 100;
  const concurrency = options.concurrency ?? 5;
  if (!Number.isInteger(batchSize) || batchSize < 1) throw new RangeError("batchSize must be positive");
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new RangeError("concurrency must be positive");

  let afterId: string | undefined;
  let processed = 0;
  while (true) {
    const batch = await load(afterId, batchSize);
    if (batch.length > batchSize) throw new Error("keyset loader returned more than requested");
    if (batch.length === 0) break;
    let previousId = afterId;
    for (const item of batch) {
      if (!item.id || (previousId !== undefined && item.id <= previousId)) {
        throw new Error("keyset loader must return unique IDs in ascending order");
      }
      previousId = item.id;
    }
    let next = 0;
    const workers = Array.from({ length: Math.min(concurrency, batch.length) }, async () => {
      while (next < batch.length) {
        const index = next++;
        const item = batch[index];
        if (item !== undefined) await processItem(item);
      }
    });
    const results = await Promise.allSettled(workers);
    const failed = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failed) throw failed.reason;
    processed += batch.length;
    const lastItem = batch[batch.length - 1];
    if (!lastItem) break;
    afterId = lastItem.id;
    if (batch.length < batchSize) break;
  }
  return processed;
}
