import { describe, expect, it, vi } from "vitest";
import { SettingRowController } from "./settingRow";

/** A promise to settle by hand, for a request that answers when the test says. */
function later<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** A row whose reads and saves answer when the test settles them, read once already as `saved`. */
async function rowSaved(saved: number) {
  const loads: ReturnType<typeof later<number>>[] = [];
  const saves: { value: number; answer: ReturnType<typeof later<number>> }[] = [];
  const onError = vi.fn<(err: unknown, during: "load" | "save") => void>();
  const row = new SettingRowController<number>({
    load: () => {
      const answer = later<number>();
      loads.push(answer);
      return answer.promise;
    },
    save: (value) => {
      const answer = later<number>();
      saves.push({ value, answer });
      return answer.promise;
    },
    onError,
  });
  const first = row.reload();
  loads[0].resolve(saved);
  await first;
  return { row, loads, saves, onError };
}

describe("a setting row", () => {
  it("takes no pick while one saves, so a slow save and a fast one can't land out of order", async () => {
    const { row, saves } = await rowSaved(5);
    const slow = row.pick(3);
    expect(row.get()).toMatchObject({ value: 3, saving: true });
    await row.pick(10);
    expect(saves.map((save) => save.value)).toEqual([3]);
    saves[0].answer.resolve(3);
    await slow;
    expect(row.get()).toMatchObject({ value: 3, saving: false, saves: 1 });

    const fast = row.pick(10);
    saves[1].answer.resolve(10);
    await fast;
    expect(row.get()).toMatchObject({ value: 10, saving: false, saves: 2 });
  });

  it("goes back to what's saved when a save fails, and says so", async () => {
    const { row, saves, onError } = await rowSaved(5);
    const pick = row.pick(3);
    saves[0].answer.reject(new Error("the server went away"));
    await pick;
    expect(row.get()).toMatchObject({ value: 5, saving: false, saves: 0 });
    expect(onError).toHaveBeenCalledWith(expect.any(Error), "save");
  });

  it("says nothing is saved when a pick after a saved one is refused", async () => {
    const { row, saves } = await rowSaved(5);
    const first = row.pick(3);
    saves[0].answer.resolve(3);
    await first;
    expect(row.get()).toMatchObject({ saves: 1, saved: true });
    const second = row.pick(10);
    saves[1].answer.reject(new Error("refused"));
    await second;
    expect(row.get()).toMatchObject({ value: 3, saving: false, saves: 1, saved: false });
  });

  it("sends a read asked for during a save once the save is done, so it can't answer with the old value", async () => {
    const { row, loads, saves } = await rowSaved(5);
    const pick = row.pick(3);
    await row.reload();
    expect(loads).toHaveLength(1);
    saves[0].answer.resolve(3);
    await vi.waitFor(() => expect(loads).toHaveLength(2));
    loads[1].resolve(3);
    await pick;
    expect(row.get()).toMatchObject({ value: 3, saving: false });
  });

  it("drops a read's answer that comes after a save it was sent before", async () => {
    const { row, loads, saves } = await rowSaved(5);
    const read = row.reload();
    const pick = row.pick(3);
    saves[0].answer.resolve(3);
    await pick;
    loads[1].resolve(5);
    await read;
    expect(row.get()).toMatchObject({ value: 3, saving: false });
  });

  it("offers nothing to pick from a setting it couldn't read", async () => {
    const onError = vi.fn<(err: unknown, during: "load" | "save") => void>();
    const save = vi.fn<(value: number) => Promise<number>>(async (value) => value);
    const row = new SettingRowController<number>({ load: () => Promise.reject(new Error("no")), save, onError });
    await row.reload();
    await row.pick(3);
    expect(row.get()).toMatchObject({ value: undefined, failed: true });
    expect(save).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.any(Error), "load");
  });
});
