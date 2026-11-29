// A model's description, which Thingport keeps as Markdown, as HTML for a site whose editor writes HTML (MakerWorld's).
import { Marked } from "marked";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
/** An address as Markdown wrote it, for an attribute: a character reference in it (`&amp;`) is one already, so it
 *  isn't escaped again, as marked's own renderer does. An autolink's is literal, and escaped whole. */
const escapeAddress = (href: string) =>
  href.replace(/[<>"']|&(?!(?:#\d{1,7}|#[Xx][a-fA-F0-9]{1,6}|\w+);)/g, (c) => ESCAPES[c] ?? c);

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
    // as is, which would carry live markup (an <img> with its onerror) past the tags left out above.
    text(token) {
      return "tokens" in token && token.tokens ? this.parser.parseInline(token.tokens) : escapeHtml(token.text);
    },
    image: ({ href, text }) =>
      PUBLIC_IMAGE.test(href) ? `<img src="${escapeAddress(href)}" alt="${escapeHtml(text)}">` : "",
    link({ href, text, tokens, autolink }) {
      const label = autolink ? escapeHtml(text) : this.parser.parseInline(tokens);
      if (!SAFE_LINK.test(href)) return label;
      return `<a href="${autolink ? escapeHtml(href) : escapeAddress(href)}">${label}</a>`;
    },
  },
});

export function descriptionHtml(text: string): string {
  return text.trim() ? (markdown.parse(text, { async: false }) as string).trim() : "";
}
