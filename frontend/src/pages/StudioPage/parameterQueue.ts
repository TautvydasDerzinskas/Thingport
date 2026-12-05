import type { ParameterUnit } from "../../studio/expressions";

// The Parameters panel's changes on their way to set_parameter. A run of ↑ / ↓ presses waits for the next before it's
// sent, as one change to undo, rather than one for every repeat of a held key. A value sent is remembered until the
// design shows it, so a unit picked meanwhile goes with that value rather than the one still on screen.

export type ParameterChange = { name: string; value: number; unit?: ParameterUnit };

/** `send` resolves to null when the change was refused. */
export function parameterQueue(send: (change: ParameterChange) => Promise<unknown>, waitMs: number) {
  const waiting = new Map<string, { value: number; timer: ReturnType<typeof setTimeout> }>();
  const sent = new Map<string, number>();
  const put = (change: ParameterChange) => {
    sent.set(change.name, change.value);
    void send(change).then((result) => {
      // Refused, it isn't on its way any more: the design keeps its own value.
      if (result === null && sent.get(change.name) === change.value) sent.delete(change.name);
    });
  };
  const flush = (name: string) => {
    const entry = waiting.get(name);
    if (!entry) return;
    clearTimeout(entry.timer);
    waiting.delete(name);
    put({ name, value: entry.value });
  };
  return {
    /** Sends this value for the parameter once no other has come for it in `waitMs`. */
    later(name: string, value: number) {
      const was = waiting.get(name);
      if (was) clearTimeout(was.timer);
      waiting.set(name, { value, timer: setTimeout(() => flush(name), waitMs) });
    },
    /** Sends what's waiting for the parameter now. */
    flush,
    /** Forgets what's waiting for the parameter, as Escape puts its field back. */
    drop(name: string) {
      const entry = waiting.get(name);
      if (entry) clearTimeout(entry.timer);
      waiting.delete(name);
    },
    /** Changes the parameter's unit, keeping its number: the one on its way if there is one, else `shown`. */
    unit(name: string, unit: ParameterUnit, shown: number) {
      flush(name);
      put({ name, value: sent.get(name) ?? shown, unit });
    },
    /** The design's parameters as they are now: a value they show has arrived. */
    seen(parameters: { name: string; value: number }[]) {
      for (const parameter of parameters) if (sent.get(parameter.name) === parameter.value) sent.delete(parameter.name);
    },
    /** Stops everything waiting. */
    clear() {
      for (const entry of waiting.values()) clearTimeout(entry.timer);
      waiting.clear();
    },
  };
}
