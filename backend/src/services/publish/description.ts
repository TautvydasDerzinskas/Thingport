// A model's description, which Thingport keeps as Markdown, as HTML for a site whose editor writes HTML (MakerWorld's).
import { Marked } from "marked";

const escapeHtml = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);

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
    image: ({ href, text }) =>
      PUBLIC_IMAGE.test(href) ? `<img src="${escapeHtml(href)}" alt="${escapeHtml(text)}">` : "",
    link({ href, tokens }) {
      const label = this.parser.parseInline(tokens);
      return SAFE_LINK.test(href) ? `<a href="${escapeHtml(href)}">${label}</a>` : label;
    },
  },
});

export function descriptionHtml(text: string): string {
  return text.trim() ? (markdown.parse(text, { async: false }) as string).trim() : "";
}
