import { useEffect, useState, useSyncExternalStore } from "react";

export type SettingRowState<T> = {
  /** What's saved, or the pick being saved; undefined while it loads, or when it couldn't be read. */
  value: T | undefined;
  /** It couldn't be read: nothing is shown as saved, so nothing can be picked as if it changed it. */
  failed: boolean;
  /** A pick is being saved: the row takes no other until it's done. */
  saving: boolean;
  /** How many picks were saved: the row flashes its tick each time it moves on. */
  saves: number;
  /** The last pick was saved, not refused: only then does the row say it's saved. */
  saved: boolean;
};

export type SettingRowIo<T> = {
  load: () => Promise<T>;
  /** Answers what's saved now. */
  save: (value: T) => Promise<T>;
  /** A read or save failed; a failed save has already gone back to what's saved. */
  onError?: (err: unknown, during: "load" | "save") => void;
};

/**
 * One admin setting, saved from its row (SettingSegmentedRow) as it's picked. Each read and save takes the next request
 * number, and only the newest request's answer is shown, so one that comes late can't put back a value that has
 * changed since. A pick isn't taken while another saves, and a read asked for meanwhile is sent once the save is done,
 * since until then the server could still answer with the old value.
 */
export class SettingRowController<T> {
  private state: SettingRowState<T> = { value: undefined, failed: false, saving: false, saves: 0, saved: false };
  private latest = 0;
  private readAfterSave = false;
  private readonly listeners = new Set<() => void>();

  constructor(private io: SettingRowIo<T>) {}

  /** What it reads, saves and tells from now on: a component's latest callbacks. */
  use(io: SettingRowIo<T>): void {
    this.io = io;
  }

  get = (): SettingRowState<T> => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Reads what's saved, for the row to show. */
  reload = async (): Promise<void> => {
    if (this.state.saving) {
      this.readAfterSave = true;
      return;
    }
    const asked = ++this.latest;
    try {
      const value = await this.io.load();
      if (asked === this.latest) this.set({ value, failed: false });
    } catch (err) {
      if (asked === this.latest) this.set({ value: undefined, failed: true });
      this.io.onError?.(err, "load");
    }
  };

  /** Saves `next`, shown at once. Nothing happens while it loads, while another pick saves, or for what's saved. */
  pick = async (next: T): Promise<void> => {
    const { value: before, saving } = this.state;
    if (before === undefined || saving || Object.is(next, before)) return;
    const asked = ++this.latest;
    this.set({ value: next, saving: true });
    try {
      const saved = await this.io.save(next);
      this.set(
        asked === this.latest
          ? { value: saved, saving: false, saves: this.state.saves + 1, saved: true }
          : { saving: false },
      );
    } catch (err) {
      this.set(
        asked === this.latest ? { value: before, saving: false, saved: false } : { saving: false, saved: false },
      );
      this.io.onError?.(err, "save");
    }
    if (this.readAfterSave) {
      this.readAfterSave = false;
      await this.reload();
    }
  };

  private set(change: Partial<SettingRowState<T>>) {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }
}

/** A SettingRowController for a component's lifetime, and its state; `io` may change between renders. */
export function useSettingRow<T>(io: SettingRowIo<T>): [SettingRowState<T>, SettingRowController<T>] {
  const [controller] = useState(() => new SettingRowController<T>(io));
  useEffect(() => controller.use(io));
  const state = useSyncExternalStore(controller.subscribe, controller.get);
  return [state, controller];
}
