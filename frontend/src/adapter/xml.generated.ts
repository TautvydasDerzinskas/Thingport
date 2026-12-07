// GENERATED from backend/src/adapter/xml.ts by scripts/sync-adapter.mjs. Don't edit it here:
// change backend/src/adapter/ and run npm run adapter:sync.
// Regex-based on purpose: model files can be hundreds of MB, too big for a DOM parser.

export function normalizePath(p: string | null | undefined): string {
  return String(p || "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "");
}

export function pathKey(p: string): string {
  return normalizePath(p).toLowerCase();
}

// What an XML reader passes over as no element: a comment, a CDATA section (read as text), a processing instruction.
const SPANS = [
  { open: "<!--", close: "-->" },
  { open: "<![CDATA[", close: "]]>" },
  { open: "<?", close: "?>" },
];
const CDATA = 1;
// A tag after its `<`: up to its `>`, past quoted values, with no `<` in it.
const TAG_BODY = /[^<>"']*(?:(?:"[^"<]*"|'[^'<]*')[^<>"']*)*>/y;

/** A text an XML reader refuses, as xmlSpans reads it: a file holding one is one the slicer can't open. */
export class NotXmlError extends Error {
  name = "NotXmlError";
}

/**
 * The text's comments, CDATA sections and processing instructions as [start, end, kind], found in one pass forward
 * that reads each tag between them whole, so a text costs one read however many it leaves open. One left open, a tag
 * without its `>` and a `<` inside a tag throw, as an XML reader refuses them; in a text that passes, the patterns
 * that read tags (TAG_ATTRS) or pass over these spans find each where this does and end it where this does.
 */
function xmlSpans(xml: string): [number, number, number][] {
  const spans: [number, number, number][] = [];
  for (let at = xml.indexOf("<"); at >= 0;) {
    const kind = SPANS.findIndex(({ open }) => xml.startsWith(open, at));
    if (kind >= 0) {
      const { open, close } = SPANS[kind];
      const end = xml.indexOf(close, at + open.length);
      if (end < 0) throw new NotXmlError(`Not XML: the ${open} at ${at} is never closed`);
      spans.push([at, end + close.length, kind]);
      at = xml.indexOf("<", end + close.length);
    } else {
      TAG_BODY.lastIndex = at + 1;
      if (!TAG_BODY.test(xml)) throw new NotXmlError(`Not XML: the tag at ${at} isn't closed before the next <`);
      at = xml.indexOf("<", TAG_BODY.lastIndex);
    }
  }
  return spans;
}

/** Throws for a text an XML reader refuses as xmlSpans reads it, before a pattern reads its tags. */
export function checkXml(xml: string): void {
  xmlSpans(xml);
}

/** The text as an XML reader reads it: its comments and processing instructions left out and its CDATA sections as
 *  escaped text, so a tag in any of them isn't taken for an element, and a CDATA section's text reads as any other. As
 *  it is, without a copy, when it has none past the declaration it opens with. Throws as xmlSpans does. */
export function plainXml(xml: string): string {
  const spans = xmlSpans(xml);
  // The declaration's name is xml alone: <?xml-note ...?> is an instruction like any other.
  const declaration = /^\uFEFF?\s*<\?xml\s[^>]*?\?>/.exec(xml)?.[0].length ?? 0;
  if (spans.every(([start]) => start < declaration)) return xml;
  const chunks: string[] = [];
  let last = 0;
  for (const [start, end, kind] of spans) {
    chunks.push(xml.slice(last, start));
    const { open, close } = SPANS[kind];
    if (kind === CDATA) chunks.push(escapeXml(xml.slice(start + open.length, end - close.length)));
    last = end;
  }
  chunks.push(xml.slice(last));
  return chunks.join("");
}

export function escapeXml(value: unknown): string {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** Text as XML stores it, its entities read: what's written out again goes through escapeXml once. */
export function decodeXml(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (entity, name: string) => {
    if (name[0] !== "#") return NAMED_ENTITIES[name.toLowerCase()];
    const code =
      name[1] === "x" || name[1] === "X" ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
}

/** A tag's attributes as a pattern's group, each quoted value read whole, as a ">" in one doesn't end the tag. It
 *  begins only where the name ends, so <item:note> or <item-x> isn't taken for an <item>. */
export const TAG_ATTRS = String.raw`(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*?)`;

// An attribute: its whole name, whatever letters it's in (XML allows most), so a value is never scanned for one, and
// its value in either quote.
const ATTRIBUTE = /([^\s=/<>"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

export function parseAttrs(attrStr: string | undefined): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const m of (attrStr || "").matchAll(ATTRIBUTE)) attrs[m[1]] = decodeXml(m[2] ?? m[3]);
  return attrs;
}

/** The attributes with the one named `name`, as parseAttrs reads it, swapped for `replacement`; null without one. */
export function replaceAttr(attrStr: string, name: string, replacement: string): string | null {
  let replaced = false;
  const out = attrStr.replace(ATTRIBUTE, (attr: string, key: string) => {
    if (key !== name) return attr;
    replaced = true;
    return replacement;
  });
  return replaced ? out : null;
}

/** `<metadata key=".." value=".."/>` pairs, as Bambu's model_settings.config writes them: each tag read whole
 *  (TAG_ATTRS), so a `>` in a value doesn't end it. */
export function readMetadata(xml: string): Record<string, string> {
  const meta: Record<string, string> = {};
  const re = new RegExp(String.raw`<metadata${TAG_ATTRS}\/?>`, "gi");
  let m;
  while ((m = re.exec(xml))) {
    const attrs = parseAttrs(m[1]);
    if (attrs.key) meta[attrs.key] = attrs.value;
  }
  return meta;
}

// indexOf rather than match(): a regex match on a big mesh allocates millions of strings.
export function countOccurrences(xml: string, needle: string): number {
  let count = 0;
  for (let at = xml.indexOf(needle); at !== -1; at = xml.indexOf(needle, at + needle.length)) count++;
  return count;
}
