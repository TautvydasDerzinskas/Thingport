// A model's description, which Thingport keeps as Markdown, as HTML for a site whose editor writes HTML (MakerWorld's),
// or as plain text for one whose description is a box of text (eufyMake's).
import * as cheerio from "cheerio";
import { decodeHTMLStrict } from "entities";
import { Marked, type Tokens } from "marked";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
/** Text or an address as Markdown wrote it: a character reference in it (`&amp;`) is one already, so it isn't escaped
 *  again, as marked's own renderer does. An autolink's, and raw HTML's, is literal, and escaped whole. */
const escapeWritten = (text: string) =>
  text.replace(/[<>"']|&(?!(?:#\d{1,7}|#[Xx][a-fA-F0-9]{1,6}|\w+);)/g, (c) => ESCAPES[c] ?? c);

const PUBLIC_IMAGE = /^https:\/\//i;
const SAFE_LINK = /^(?:https?:|mailto:)/i;

// Line breaks kept as the model page shows them (remark-breaks there). Raw HTML is left out, links go only to web and
// mail addresses, and only pictures on the open web come: one of the model's own (/api/...) is nowhere the site can
// reach.
const markdown = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html: () => "",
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
      return `<img src="${escapeWritten(href)}" alt="${escapeWritten(alt)}">`;
    },
    link({ href, text, tokens, autolink }) {
      const label = autolink ? escapeHtml(text) : this.parser.parseInline(tokens);
      if (!SAFE_LINK.test(href)) return label;
      return `<a href="${autolink ? escapeHtml(href) : escapeWritten(href)}">${label}</a>`;
    },
  },
});

export function descriptionHtml(text: string): string {
  return text.trim() ? (markdown.parse(text, { async: false }) as string).trim() : "";
}

/** HTML's text as a browser reads it (its textContent): markup left out, character references read as HTML reads them,
 *  so one it doesn't know stays as written. */
const htmlText = (html: string) => cheerio.load(html, null, false).text();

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
    html: () => "",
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
      const label = this.parser.parseInline(token.tokens);
      const href = decoded(token.href);
      return SAFE_LINK.test(href) && label.trim() !== href ? `${label} (${href})` : label;
    },
    text(token) {
      if ("tokens" in token && token.tokens) return this.parser.parseInline(token.tokens);
      // Its character references as the model page shows them ("&amp;" an ampersand, "&copy;" ©); inside raw HTML
      // (`escaped`) as written, as the HTML version shows it.
      return "escaped" in token && token.escaped ? token.text : decoded(token.text);
    },
  },
});

export function descriptionText(text: string): string {
  if (!text.trim()) return "";
  codeBlocks = [];
  try {
    const plain = plainMarkdown.parse(text.replaceAll(CODE_MARK, ""), { async: false }) as string;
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
