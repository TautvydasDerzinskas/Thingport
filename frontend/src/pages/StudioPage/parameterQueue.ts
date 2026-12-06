import type { ParameterUnit } from "../../studio/expressions";

// The Parameters panel's changes on their way to set_parameter. A run of ↑ / ↓ presses waits for the next before it's
// sent, as one change to undo, rather than one for every repeat of a held key. A value sent is remembered until its
// command is answered, so a unit picked meanwhile goes with that value rather than the one still on screen; and a
// panel subscribed to it shows what's waiting and on its way, as it changes.

export type ParameterChange = { name: string; value: number; unit?: ParameterUnit };

/** How long a run of ↑ / ↓ presses waits for the next before it's sent, as one change to undo. */
export const PARAMETER_WAIT_MS = 300;

/**
 * A send for the queue that's answered once the server has the change, not as soon as the design shows it: `run` can
 * show a change before saving it, and a reload meanwhile, as an assistant's steps bring, can show the design without
 * it. A refused one is answered at once, with null.
 */
export function savingSend<C>(run: (change: C) => Promise<unknown>, saved: () => Promise<unknown>) {
  return async (change: C) => {
    const result = await run(change);
    if (result !== null) await saved();
    return result;
  };
}

/** `send` resolves once the server has the change, or to null when it was refused: see `savingSend`. */
export function parameterQueue(send: (change: ParameterChange) => Promise<unknown>, waitMs: number) {
  const waiting = new Map<string, { value: number; timer: ReturnType<typeof setTimeout> }>();
  // The value last sent for each parameter, with the send it went in; and the unit last sent, with its own send, which
  // a value sent after it doesn't take over: refused, that unit isn't on its way any more.
  const sent = new Map<string, { value: number; send: symbol }>();
  const units = new Map<string, { unit: ParameterUnit; send: symbol }>();
  let version = 0;
  const listeners = new Set<() => void>();
  const changed = () => {
    version += 1;
    for (const listener of listeners) listener();
  };
  const put = (change: ParameterChange) => {
    const own = Symbol(change.name);
    sent.set(change.name, { value: change.value, send: own });
    if (change.unit) units.set(change.name, { unit: change.unit, send: own });
    changed();
    // Answered, the design shows it; refused or failed, it keeps its own value. Either way it isn't on its way any
    // more, unless a later send has the parameter now: an earlier answer showing the same number doesn't speak for that one.
    const settle = () => {
      const value = sent.get(change.name)?.send === own && sent.delete(change.name);
      const unit = units.get(change.name)?.send === own && units.delete(change.name);
      if (value || unit) changed();
    };
    void send(change).then(settle, settle);
  };
  const drop = (name: string) => {
    const entry = waiting.get(name);
    if (!entry) return;
    clearTimeout(entry.timer);
    waiting.delete(name);
    changed();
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
      changed();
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
    /** The unit on its way for the parameter, if one is: what a choice of unit is weighed against. */
    unitHeld(name: string): ParameterUnit | undefined {
      return units.get(name)?.unit;
    },
    /** For useSyncExternalStore: told of every change to what's waiting or on its way. */
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** For useSyncExternalStore: a number that moves on with every change. */
    version: () => version,
    /** The design's parameters now: what's waiting for one it no longer has, as an assistant or an undo can take one
     *  away, is dropped, so nothing sets it again. */
    present(names: Iterable<string>) {
      const kept = new Set(names);
      // A Map lets its entries go as it's walked.
      for (const name of waiting.keys()) if (!kept.has(name)) drop(name);
    },
    /** Sends everything waiting now, as the page lets go of the design it's for. */
    flushAll() {
      // A Map lets its entries go as it's walked.
      for (const name of waiting.keys()) flush(name);
    },
  };
}

export type ParameterQueue = ReturnType<typeof parameterQueue>;
