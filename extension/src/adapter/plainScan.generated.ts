// GENERATED from backend/src/adapter/plainScan.ts by scripts/sync-adapter.mjs. Don't edit it here:
// change backend/src/adapter/ and run npm run adapter:sync.
// What a plain 3MF's models say about its colours, read in pieces: how many colours they define, and whether every
// triangle is painted already, the way PrusaSlicer reads. The server reads the models as streams
// (services/threeMfFormat.ts), Thingport Grab as the strings it unzips, both with this.

import type { PlainModelScan } from "./format.generated";

// A colour's, a base material's or a triangle's tag, its quoted values (in either quote) read whole and none holding a
// "<", as XML allows none, so an attribute's text isn't taken for an attribute. Without its ">", the start of one, up
// to the end of a last value it holds unfinished.
const TAG = String.raw`<(?:[\w-]+:)?(color|base|triangle)(?=[\s/>])((?:[^<>"']|"[^"<]*"|'[^'<]*')*`;
const TAG_RE = new RegExp(`${TAG})>`, "gi");
const TAG_START_RE = new RegExp(String.raw`^${TAG}(?:"[^"<]*|'[^'<]*)?)`, "i");
// An attribute named one of `names` with its value starting as `value` says, past the attributes before it, each read
// whole, so a name in another's value isn't taken for one.
const attribute = (names: string, value: string) =>
  new RegExp(String.raw`^(?:\s*[^\s=/<>"']+\s*=\s*(?:"[^"]*"|'[^']*'))*?\s*(?:${names})\s*=\s*["']${value}`, "i");
const COLOUR = { color: attribute("color", "#?([0-9a-f]{6})"), base: attribute("displaycolor", "#?([0-9a-f]{6})") };
const PAINTED = attribute("slic3rpe:mmu_segmentation|paint_color", "[0-9a-f]");
// Only a triangle naming painting is read for it, as most aren't painted.
const NAMES_PAINT = /mmu_segmentation|paint_color/i;
// A tag from its "<" to its ">", past a ">" in a quoted value: one that doesn't reach it goes on in the next piece.
const WHOLE_TAG = /<(?:[^<>"']|"[^"<]*"|'[^'<]*')*>/y;
// What isn't a tag, from its start to its own end, whatever quotes it holds: a comment, a CDATA section, an instruction.
const NOT_TAGS: [string, string][] = [
  ["<!--", "-->"],
  ["<![CDATA[", "]]>"],
  ["<?", "?>"],
];

/** Where the text's unfinished end starts, its length where nothing is left unfinished: a comment, CDATA section or
 *  instruction from its opener to its own end, whatever quotes or "<" it holds, else the last tag from its "<" to its
 *  ">", past a ">" in a quoted value. */
function unfinishedAt(text: string): number {
  const last = text.lastIndexOf("<");
  if (last < 0) return text.length;
  // The outermost one holding the last "<", or opened before it and not ended: all of it ends where that one does.
  let from = -1;
  let ended = false;
  for (const [start, end] of NOT_TAGS) {
    const at = text.lastIndexOf(start, last);
    if (at < 0) continue;
    const close = text.indexOf(end, at + start.length);
    if (close >= 0 && close + end.length <= last) continue;
    if (from < 0 || at < from) [from, ended] = [at, close >= 0];
  }
  if (from >= 0) return ended ? text.length : from;
  WHOLE_TAG.lastIndex = last;
  return WHOLE_TAG.test(text) ? text.length : last;
}

export type PlainModelScanner = {
  /** The next piece of a model file's text; a tag split between two pieces is read with the second. */
  add(text: string): void;
  /** The end of one model file: what's left over isn't a whole tag. */
  endFile(): void;
  result(): PlainModelScan;
};

/** The most of a tag kept from one piece for the next. A longer one (a comment that never ends, say) is read from its
 *  start alone, so that it isn't searched again with every piece and kept whole. */
export const MAX_CARRY = 64 * 1024;

export function plainModelScanner(): PlainModelScanner {
  const colours = new Set<string>();
  let triangles = 0;
  let painted = 0;
  let carry = "";
  // Inside a tag too long to keep: the rest of it, up to its `>`, is passed over.
  let skipping = false;
  const readTag = (name: string, attrStr: string) => {
    const kind = name.toLowerCase();
    if (kind === "triangle") {
      triangles++;
      if (NAMES_PAINT.test(attrStr) && PAINTED.test(attrStr)) painted++;
      return;
    }
    const colour = COLOUR[kind as "color" | "base"].exec(attrStr)?.[1];
    if (colour) colours.add(colour.toUpperCase());
  };
  const read = (whole: string) => {
    for (const m of whole.matchAll(TAG_RE)) readTag(m[1], m[2]);
  };
  return {
    add(text) {
      if (skipping) {
        const close = text.indexOf(">");
        if (close < 0) return;
        text = text.slice(close + 1);
        skipping = false;
      }
      const all = carry + text;
      const end = unfinishedAt(all);
      read(all.slice(0, end));
      carry = all.slice(end);
      if (carry.length <= MAX_CARRY) return;
      const open = carry.indexOf("<");
      if (open >= 0) {
        // What its start says: a triangle, painted or not, or a colour.
        const start = TAG_START_RE.exec(carry.slice(open));
        if (start) readTag(start[1], start[2]);
        skipping = true;
      }
      carry = "";
    },
    endFile() {
      carry = "";
      skipping = false;
    },
    result: () => ({ colours: colours.size, painted: triangles > 0 && painted === triangles }),
  };
}
