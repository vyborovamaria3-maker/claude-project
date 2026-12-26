import { describe, expect, it } from "vitest";
import { processKeysetBatches } from "../src/jobs/batch";

describe("bounded keyset batch processing", () => {
  it("uses a stable cursor and never exceeds configured concurrency", async () => {
    const all = Array.from({ length: 13 }, (_, index) => ({ id: String(index + 1).padStart(2, "0") }));
    const cursors: Array<string | undefined> = [];
    let active = 0;
    let peak = 0;
    const processed: string[] = [];
    const count = await processKeysetBatches(
      async (after, take) => {
        cursors.push(after);
        return all.filter((row) => !after || row.id > after).slice(0, take);
      },
      async (row) => {
        active++;
        peak = Math.max(peak, active);
        await Promise.resolve();
        processed.push(row.id);
        active--;
      },
      { batchSize: 5, concurrency: 2 }
    );
    expect(count).toBe(13);
    expect(cursors).toEqual([undefined, "05", "10"]);
    expect(peak).toBeLessThanOrEqual(2);
    expect([...processed].sort()).toEqual(all.map((row) => row.id));
  });

  it("does not advance to another batch after a failure", async () => {
    let loads = 0;
    await expect(processKeysetBatches(
      async () => { loads++; return [{ id: "01" }, { id: "02" }]; },
      async (row) => { if (row.id === "02") throw new Error("send failed"); },
      { batchSize: 2, concurrency: 2 }
    )).rejects.toThrow("send failed");
    expect(loads).toBe(1);
  });

  it("rejects invalid limits and unstable cursors", async () => {
    await expect(processKeysetBatches(async () => [], async () => {}, { concurrency: 0 })).rejects.toThrow("concurrency");
    await expect(processKeysetBatches(async () => [{ id: "b" }, { id: "a" }], async () => {})).rejects.toThrow("ascending");
  });
});
