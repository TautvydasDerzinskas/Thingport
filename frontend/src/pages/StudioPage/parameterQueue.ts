import type { ParameterUnit } from "../../studio/expressions";

// The Parameters panel's changes on their way to set_parameter. A run of ↑ / ↓ presses waits for the next before it's
// sent, as one change to undo, rather than one for every repeat of a held key. A value sent is remembered until its
// command is answered, so a unit picked meanwhile goes with that value rather than the one still on screen.

export type ParameterChange = { name: string; value: number; unit?: ParameterUnit };

/** How long a run of ↑ / ↓ presses waits for the next before it's sent, as one change to undo. */
export const PARAMETER_WAIT_MS = 300;

/** `send` resolves once the design shows the change, or to null when it was refused, as `run()` does. */
export function parameterQueue(send: (change: ParameterChange) => Promise<unknown>, waitMs: number) {
  const waiting = new Map<string, { value: number; timer: ReturnType<typeof setTimeout> }>();
  // The value last sent for each parameter, with the send it went in.
  const sent = new Map<string, { value: number; send: symbol }>();
  const put = (change: ParameterChange) => {
    const own = Symbol(change.name);
    sent.set(change.name, { value: change.value, send: own });
    void send(change).then(() => {
      // Answered, the design shows it; refused, it keeps its own value. Either way it isn't on its way any more, unless
      // a later send has the parameter now: an earlier answer showing the same number doesn't speak for that one.
      if (sent.get(change.name)?.send === own) sent.delete(change.name);
    });
  };
  const drop = (name: string) => {
    const entry = waiting.get(name);
    if (entry) clearTimeout(entry.timer);
    waiting.delete(name);
  };
  const flush = (name: string) => {
    const entry = waiting.get(name);
    if (!entry) return;
    clearTimeout(entry.timer);
    waiting.delete(name);
    put({ name, value: entry.value });
  };
  return {
    /**
     * Sends this value for the parameter once no other has come for it in `waitMs`. One the parameter comes to anyway,
     * the value on its way or else `shown`, only drops what's waiting: a step back, or a field left on a step already
     * sent, isn't another change to undo.
     */
    later(name: string, value: number, shown: number) {
      drop(name);
      if (value === (sent.get(name)?.value ?? shown)) return;
      waiting.set(name, { value, timer: setTimeout(() => flush(name), waitMs) });
    },
    /** Sends what's waiting for the parameter now. */
    flush,
    /** Forgets what's waiting for the parameter, as Escape puts its field back. */
    drop,
    /** Changes the parameter's unit, keeping its number: the one on its way if there is one, else `shown`. */
    unit(name: string, unit: ParameterUnit, shown: number) {
      flush(name);
      put({ name, value: sent.get(name)?.value ?? shown, unit });
    },
    /** The parameter's value waiting or on its way, if one is: what a field shown for it now starts from. */
    held(name: string): number | undefined {
      return waiting.get(name)?.value ?? sent.get(name)?.value;
    },
    /** Stops everything waiting. */
    clear() {
      for (const entry of waiting.values()) clearTimeout(entry.timer);
      waiting.clear();
    },
  };
}

export type ParameterQueue = ReturnType<typeof parameterQueue>;
