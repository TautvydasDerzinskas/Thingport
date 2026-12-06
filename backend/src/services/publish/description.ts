// A model's description, which Thingport keeps as Markdown, as HTML for a site whose editor writes HTML (MakerWorld's),
// as Markdown for one whose editor writes Markdown (Thingiverse's), or as plain text for one whose description is a box
// of text (eufyMake's).
import * as cheerio from "cheerio";
import { decodeHTMLStrict } from "entities";
import { type Links, Marked, type Token, type Tokens } from "marked";
import type { PublishRules } from "../../providers/_lib/types.generated";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
/** Text or an address as Markdown wrote it: a character reference in it (`&amp;`) is one already, so it isn't escaped
 *  again, as marked's own renderer does. An autolink's, and raw HTML's, is literal, and escaped whole. */
const escapeWritten = (text: string) =>
  text.replace(/[<>"']|&(?!(?:#\d{1,7}|#[Xx][a-fA-F0-9]{1,6}|\w+);)/g, (c) => ESCAPES[c] ?? c);

const PUBLIC_IMAGE = /^https:\/\//i;
const SAFE_LINK = /^(?:https?:|mailto:)/i;

/** Characters a description's links and pictures may come to once it's converted, each use written out with its
 *  address: a link defined once and used thousands of times would otherwise make a 100,000-character description
 *  hundreds of millions long, which no site takes and which would hold the server up while it's built. */
export const CONVERTED_MAX = 1_000_000;
export class DescriptionTooLong extends Error {}
// What's left of CONVERTED_MAX in the conversion going on; none is going on outside `within`.
let budget = Number.POSITIVE_INFINITY;
// Every character spent so far: what a link's label spent is the difference across it.
let charged = 0;
/** A link or picture as converted, counted against what's left: past it the conversion stops. Of a link, what its
 *  label spent since `from` (a picture in it, as itself) isn't counted again; its words are, with the address. */
function spend(text: string, from = charged): string {
  const cost = text.length - (charged - from);
  charged += cost;
  budget -= cost;
  if (budget < 0) throw new DescriptionTooLong("The description is too long once its links are written out");
  return text;
}
function within<T>(convert: () => T): T {
  const outer = budget;
  budget = CONVERTED_MAX;
  try {
    return convert();
  } finally {
    budget = outer;
  }
}

// Line breaks kept as the model page shows them (remark-breaks there). Raw HTML keeps only its words, links go only to
// web and mail addresses, and only pictures on the open web come: one of the model's own (/api/...) is nowhere the site
// can reach.
const markdown = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    // A block's words, as text; of a tag in a line of text nothing (its words are the text's).
    html: ({ text, block }) => (block ? shownHtml(text) : ""),
    // Text is escaped whatever marked makes of the HTML around it: after a raw <code> or <pre> it hands on what follows
    // as is (`escaped`), which would carry live markup (an <img> with its onerror) past the tags left out above, so that
    // is escaped whole. Written text keeps its character references, as marked's own renderer does.
    text(token) {
      if ("tokens" in token && token.tokens) return this.parser.parseInline(token.tokens);
      return "escaped" in token && token.escaped ? escapeHtml(token.text) : escapeWritten(token.text);
    },
    // Its alt text plain, as marked's own renderer makes it: its words without their Markdown, references kept.
    image({ href, text, tokens }) {
      if (!PUBLIC_IMAGE.test(href)) return "";
      const alt = tokens ? this.parser.parseInline(tokens, this.parser.textRenderer) : text;
      return spend(`<img src="${escapeWritten(href)}" alt="${escapeWritten(alt)}">`);
    },
    link({ href, text, tokens, autolink }) {
      const from = charged;
      const label = autolink ? escapeHtml(text) : this.parser.parseInline(tokens);
      if (!SAFE_LINK.test(href)) return label;
      return spend(`<a href="${autolink ? escapeHtml(href) : escapeWritten(href)}">${label}</a>`, from);
    },
  },
});

/** The description as HTML. Throws where its links and pictures come to more than CONVERTED_MAX. */
export function descriptionHtml(text: string): string {
  return text.trim() ? within(() => markdown.parse(text, { async: false }) as string).trim() : "";
}

/** Raw HTML's words as paragraphs of HTML, escaped so nothing in them is markup, each line of one kept. */
const shownHtml = (html: string) =>
  htmlShown(html)
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>\n`)
    .join("");

/** HTML's text as a browser reads it (its textContent): markup left out, character references read as HTML reads them,
 *  so one it doesn't know stays as written. */
const htmlText = (html: string) => cheerio.load(html, null, false).text();

/** Whether a description shows anything on a site once what only this instance can open is left out: words, or a
 *  picture off the open web. */
export function descriptionShowsAnything(text: string): boolean {
  let html: string;
  try {
    html = descriptionHtml(text);
  } catch (err) {
    // Its links alone come to more than any site takes: they show.
    if (err instanceof DescriptionTooLong) return true;
    throw err;
  }
  return htmlText(html).trim() !== "" || /<img\b/i.test(html);
}

/** HTML's length as a site's editor counts it toward its limit: its text's, in UTF-16 units as a browser counts. */
export function htmlTextLength(html: string): number {
  return htmlText(html).length;
}

// Tags that end a line, whose words stay apart once the tags are gone; any other tag sits inside a word or between two.
const LINE_TAGS = /<\/?(?:p|div|li|ul|ol|h[1-6]|blockquote|pre|table|thead|tbody|tr|td|th|br|hr)\b[^>]*>/gi;

/** A description as descriptionHtml writes it, held to `room` characters of text (htmlTextLength): its blocks from the
 *  start while they fit, then as many words of the next as do, plain and ending in an ellipsis. */
export function descriptionHtmlWithin(text: string, room: number): string {
  const whole = descriptionHtml(text);
  if (htmlTextLength(whole) <= room) return whole;
  let html = "";
  let left = room;
  for (const token of markdown.lexer(text)) {
    const block = markdown.parser([token]);
    const length = htmlTextLength(block);
    if (length <= left) {
      html += block;
      left -= length;
      continue;
    }
    let words = "";
    for (const char of htmlText(block.replace(LINE_TAGS, " ")).replace(/\s+/g, " ").trim()) {
      if (words.length + char.length > left - 1) {
        // A word it would cut is left out, unless it's the only one.
        if (char !== " " && words.includes(" ")) words = words.replace(/\S*$/, "");
        break;
      }
      words += char;
    }
    if (words.trim()) html += `<p>${escapeHtml(words.trimEnd())}…</p>`;
    break;
  }
  return html.trim();
}

/** How a site gets a description (PublishRules.descriptionAs). */
export type DescriptionForm = NonNullable<PublishRules["descriptionAs"]>;

/** A description's length as a site getting it as `form` counts it toward its limit: as HTML its text as a browser
 *  reads it, as Markdown or plain text as written. Without a form, as typed. One whose links and pictures come to more
 *  than CONVERTED_MAX is CONVERTED_MAX + 1 long, without being written out. */
export function descriptionLength(text: string, form: DescriptionForm | undefined): number {
  try {
    if (form === "html") return htmlTextLength(descriptionHtml(text));
    if (form === "markdown") return descriptionMarkdown(text).length;
    if (form === "text") return descriptionText(text).length;
    return text.length;
  } catch (err) {
    if (err instanceof DescriptionTooLong) return CONVERTED_MAX + 1;
    throw err;
  }
}

/** Whether a description's links and pictures, each written out with its address, come to more than any site takes
 *  (CONVERTED_MAX) as HTML or as plain text: the publish route refuses it on every site. `html` and `plain`: its
 *  lengths so, where they're known. */
export function descriptionLinksTooLong(
  text: string,
  html = descriptionLength(text, "html"),
  plain = descriptionLength(text, "text"),
): boolean {
  return Math.max(html, plain) > CONVERTED_MAX;
}

/** A line of plain text (a title) as a paragraph of HTML, nothing in it read as Markdown. */
export function paragraphHtml(text: string): string {
  return text.trim() ? `<p>${escapeHtml(text.trim())}</p>` : "";
}

// Where a code block goes while the text around it is tidied: its spaces, blank lines and edges are what it says. A
// character reference that reads as the mark is text, so it's dropped.
const CODE_MARK = "\uE000";
const CODE_AT = /\uE000(\d+)\uE000/g;
let codeBlocks: string[] = [];
const decoded = (text: string) => decodeHTMLStrict(text).replaceAll(CODE_MARK, "");

// The same as plain text: its paragraphs apart by a blank line, list items on lines of their own, a link's address
// after its words, and nothing of Markdown's own marks or raw HTML. Code is as it was written, character references
// in it too, as Markdown keeps them there.
const plainMarkdown = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    // A block's words; of a line of text's tags (its words are its text's), a break.
    html: ({ text, block }) => (block ? `${htmlShown(text)}\n\n` : /^<br\s*\/?>$/i.test(text.trim()) ? "\n" : ""),
    space: () => "",
    hr: () => "\n",
    br: () => "\n",
    heading({ tokens }) {
      return `${this.parser.parseInline(tokens)}\n\n`;
    },
    paragraph({ tokens }) {
      return `${this.parser.parseInline(tokens)}\n\n`;
    },
    blockquote({ tokens }) {
      return this.parser.parse(tokens);
    },
    code: ({ text }) => `${CODE_MARK}${codeBlocks.push(text) - 1}${CODE_MARK}\n\n`,
    list(token) {
      const start = typeof token.start === "number" ? token.start : 1;
      const items = token.items.map((item, i) => {
        // A task's box after its number, or in place of the bullet.
        const task = item.task ? (item.checked ? "[x] " : "[ ] ") : "";
        const mark = token.ordered ? `${start + i}. ${task}` : task || "• ";
        // Its blocks a line each, a nested list's included, which marked would run on after a tight item's words.
        const blocks = item.tokens.map((block) => this.parser.parse([block]).trim()).filter(Boolean);
        return mark + blocks.join("\n").replace(/\n+/g, "\n  ");
      });
      return `${items.join("\n")}\n\n`;
    },
    checkbox: () => "",
    table(token) {
      const row = (cells: Tokens.TableCell[]) => cells.map((cell) => this.parser.parseInline(cell.tokens)).join(" | ");
      return `${[row(token.header), ...token.rows.map(row)].join("\n")}\n\n`;
    },
    strong({ tokens }) {
      return this.parser.parseInline(tokens);
    },
    em({ tokens }) {
      return this.parser.parseInline(tokens);
    },
    del({ tokens }) {
      return this.parser.parseInline(tokens);
    },
    codespan: ({ text }) => text,
    // A picture's alt text, its words without their Markdown; one with none leaves nothing.
    image({ text, tokens }) {
      return tokens ? this.parser.parseInline(tokens) : decoded(text);
    },
    link(token) {
      // An autolink is its address as written, references and all; another link's destination is read as an address.
      if ("autolink" in token && token.autolink) return token.text;
      const from = charged;
      const label = this.parser.parseInline(token.tokens);
      const href = decoded(token.href);
      return SAFE_LINK.test(href) && label.trim() !== href ? spend(`${label} (${href})`, from) : label;
    },
    text(token) {
      if ("tokens" in token && token.tokens) return this.parser.parseInline(token.tokens);
      // Its character references as the model page shows them ("&amp;" an ampersand, "&copy;" ©); inside raw HTML
      // (`escaped`) as written, as the HTML version shows it.
      return "escaped" in token && token.escaped ? token.text : decoded(token.text);
    },
  },
});

/** The description as plain text. Throws where its links come to more than CONVERTED_MAX. */
export function descriptionText(text: string): string {
  if (!text.trim()) return "";
  codeBlocks = [];
  try {
    const plain = within(() => plainMarkdown.parse(text.replaceAll(CODE_MARK, ""), { async: false }) as string);
    const blocks = codeBlocks;
    return plain
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
      .replace(CODE_AT, (_, at: string) => blocks[Number(at)] ?? "");
  } finally {
    codeBlocks = [];
  }
}

/** A description as Markdown, for a site whose editor writes Markdown (Thingiverse's): as it is, but for what only this
 *  instance can open, as descriptionHtml leaves it out too: a picture off the open web goes, and a link to anywhere but
 *  a web or mail address, or a heading on the page, keeps only its words. Raw HTML keeps only its words, as text: the
 *  model page shows it as text, and the site would read it as markup. */
export function descriptionMarkdown(text: string): string {
  const tokens = markdown.lexer(text);
  references = tokens.links;
  // Blank lines at either end go, and the spaces before its first line, but for an indent that makes it code.
  const out = rewritten(tokens)
    .replace(/^(?:[ \t]*\n)+/, "")
    .trimEnd();
  // Only link definitions left (a picture's, the picture gone) show nothing.
  if (markdown.lexer(out).every((token) => token.type === "def" || token.type === "space")) return "";
  return /^(?: {4}|\t)/.test(out) ? out : out.trimStart();
}

const KEPT_LINK = /^(?:https?:|mailto:|#)/i;
/** The description's link definitions (`[pic]: /api/...`), which a link's label read again resolves its pictures by. */
let references: Links = {};
/** Raw HTML's words, as a browser would show them, each block's and line's apart, written so nothing in them reads as
 *  Markdown or HTML, and with no line's indent left to make it code. `block`: an HTML block of lines of its own, not a
 *  tag in a line of text. */
function htmlWords(html: string, block: boolean): string {
  const words = htmlShown(html)
    .replace(/[\\`*_[\]~|<>&#!]/g, "\\$&")
    // What starts a line as a list, a rule or a heading's underline.
    .replace(/^[-+=]/gm, "\\$&")
    .replace(/^(\d{1,9})([.)])/gm, "$1\\$2");
  // A tag in a line that a browser breaks it at leaves a space: a new line there would end a heading or a table's row.
  if (!block) return words.trim() ? words : words && " ";
  return words.trim() + html.slice(html.trimEnd().length);
}
/** Raw HTML's words as a browser shows them: scripts and styles left out, each block and line apart, no indents. */
function htmlShown(html: string): string {
  const $ = cheerio.load(html, null, false);
  $("script, style").remove();
  $("br").replaceWith("\n");
  $(HTML_BLOCKS).before("\n\n").after("\n\n");
  // A reference reading as the mark a code block is held by is text, so it's dropped (as `decoded` drops it).
  return $.text()
    .replaceAll(CODE_MARK, "")
    .replace(/^[ \t]+/gm, "")
    .replace(/\n{3,}/g, "\n\n");
}
const HTML_BLOCKS =
  "address, article, aside, blockquote, dd, details, div, dl, dt, figcaption, figure, footer, h1, h2, h3, h4, h5, h6, " +
  "header, hr, li, main, nav, ol, p, pre, section, summary, table, tr, ul";
const leftOut = (token: Token) => token.type === "image" && !PUBLIC_IMAGE.test(token.href);
const rawOf = (tokens: Token[]) => tokens.map((token) => token.raw).join("");

/** Pieces read end to end from one text (each one's `raw` is its own part of it), with what's left out gone; anything
 *  else, code included, stays as written. A block left empty goes with the blank lines after it, and a picture on a
 *  line of its own with its line break, so the lines around it stay one paragraph. */
function rewritten(tokens: Token[]): string {
  const parts = tokens.map(rewrite);
  tokens.forEach((token, i) => {
    const [before, after] = [tokens[i - 1], tokens[i + 1]];
    // A tag's space in a line of text stays.
    if (token.raw.trim() && !parts[i].trim() && !(token.type === "html" && !(token as Tokens.HTML).block)) {
      parts[i] = "";
      if (after?.type === "space") parts[i + 1] = "";
    }
    if (!leftOut(token)) return;
    if (after?.type === "br" && (!before || before.type === "br")) parts[i + 1] = "";
    else if (before?.type === "br" && !after) parts[i - 1] = "";
  });
  return parts.join("");
}

function rewrite(token: Token): string {
  if (token.type === "image") return leftOut(token) ? "" : token.raw;
  if (token.type === "html") return htmlWords(token.raw, (token as Tokens.HTML).block);
  if (token.type === "link" && !KEPT_LINK.test(token.href)) return labelOf(token.raw)?.rewritten ?? token.text;
  if (token.type === "list") {
    const items = rawOf(token.items);
    return token.raw.startsWith(items) ? token.items.map(rewrite).join("") + token.raw.slice(items.length) : token.raw;
  }
  if (token.type === "table") return tableRewritten(token as Tokens.Table);
  if (!("tokens" in token) || !token.tokens) return token.raw;
  const was = rawOf(token.tokens);
  const now = rewritten(token.tokens);
  if (now === was) return token.raw;
  if (!now.trim()) return "";
  // Its own markers (`**`, `# `, `- `) around the part its pieces were read from.
  const at = token.raw.indexOf(was);
  if (at >= 0) return token.raw.slice(0, at) + now + token.raw.slice(at + was.length);
  // Read from lines without their `> ` or the item's indent, which go back on.
  const end = token.raw.match(/\n*$/)?.[0] ?? "";
  const lines = now.replace(/\n+$/, "").split("\n");
  if (token.type === "blockquote") return lines.map((line) => (line ? `> ${line}` : ">")).join("\n") + end;
  // A link whose label it read without its escapes (`\[`), read again from the label as written.
  if (token.type === "link") {
    const label = labelOf(token.raw);
    return label ? `[${label.rewritten}${token.raw.slice(label.end)}` : token.raw;
  }
  if (token.type !== "list_item") return token.raw;
  // Its marker and the spaces or tab after it, where its first line's text starts, counted in columns as a tab reaches
  // the next of every four. One with that line empty, or with five or more after the marker (code, kept in its first
  // line's text), starts one past the marker.
  const [, bullet, gap] = /^( {0,3}(?:[-+*]|\d{1,9}[.)]))([ \t]*)/.exec(token.raw) ?? [];
  if (!bullet) return token.raw;
  const columns = (text: string) => [...text].reduce((col, char) => (char === "\t" ? col + 4 - (col % 4) : col + 1), 0);
  const width = columns(bullet + gap) - bullet.length;
  if (lines[0] && !width) return token.raw;
  const marker = !lines[0] ? bullet : width > 4 ? `${bullet} ` : bullet + gap;
  const indent = " ".repeat(columns(marker) + (lines[0] ? 0 : 1));
  return marker + lines.map((line, i) => (i && line ? indent + line : line)).join("\n") + end;
}

/** A link's label as written, from just past its `[` to the `]` that closes it (`end`), and that label with what's left
 *  out gone; null for one without (an autolink). Read from the source as escapes there, which its pieces lost, stay. */
function labelOf(raw: string): { rewritten: string; end: number } | null {
  if (!raw.startsWith("[")) return null;
  let depth = 1;
  for (let i = 1; i < raw.length; i++) {
    const char = raw[i];
    if (char === "\\") i++;
    else if (char === "`") {
      // A code span, whose brackets are its own.
      const run = /^`+/.exec(raw.slice(i))![0];
      const close = raw.indexOf(run, i + run.length);
      i = close < 0 ? i + run.length - 1 : close + run.length - 1;
    } else if (char === "[") depth++;
    else if (char === "]" && !--depth) {
      const lexer = new markdown.Lexer(markdown.defaults);
      lexer.tokens.links = references;
      return { rewritten: rewritten(lexer.inlineTokens(raw.slice(1, i))), end: i };
    }
  }
  return null;
}

/** A table's cells, each found in its row in turn, as a cell's text is its row's part between two pipes: a pipe in it is
 *  written `\|` there, and read as a plain one. */
function tableRewritten(table: Tokens.Table): string {
  const escaped = (text: string) => text.replace(/\|/g, "\\|");
  let raw = table.raw;
  let from = 0;
  for (const cell of [...table.header, ...table.rows.flat()]) {
    const was = escaped(rawOf(cell.tokens));
    const at = raw.indexOf(was, from);
    if (at < 0) continue;
    const now = escaped(rewritten(cell.tokens));
    raw = raw.slice(0, at) + now + raw.slice(at + was.length);
    from = at + now.length;
  }
  return raw;
}
