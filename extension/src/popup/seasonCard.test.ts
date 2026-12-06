import path from "node:path";
import { compile } from "sass";
import { describe, expect, it } from "vitest";
import { dismissWithEscape } from "./seasonCard";

const SRC = path.resolve(import.meta.dirname, "..");

/** Just enough of an element: events, a dataset, and whether it's pointed at or focused. */
class Fake extends EventTarget {
  dataset: Record<string, string> = {};
  hovered = false;
  focused = false;
  matches(selector: string): boolean {
    return (selector.includes(":hover") && this.hovered) || (selector.includes(":focus-visible") && this.focused);
  }
}

function escape(target: EventTarget): Event {
  const event = Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" });
  target.dispatchEvent(event);
  return event;
}

function setUp() {
  const mark = new Fake();
  const card = new Fake();
  const doc = new EventTarget();
  dismissWithEscape(mark as unknown as HTMLElement, card as unknown as HTMLElement, doc as Document);
  return { mark, card, doc };
}

describe("the season card's Escape", () => {
  it("hides the card while the icon is focused, and takes the key so the view under it stays", () => {
    const { mark, card, doc } = setUp();
    mark.focused = true;
    expect(escape(doc).defaultPrevented).toBe(true);
    expect(card.dataset).toHaveProperty("dismissed");
  });

  it("hides it while the icon or the card is pointed at", () => {
    const a = setUp();
    a.mark.hovered = true;
    escape(a.doc);
    expect(a.card.dataset).toHaveProperty("dismissed");
    const b = setUp();
    b.card.hovered = true;
    escape(b.doc);
    expect(b.card.dataset).toHaveProperty("dismissed");
  });

  it("leaves Escape to the rest of the popup when the card isn't showing", () => {
    const { card, doc } = setUp();
    expect(escape(doc).defaultPrevented).toBe(false);
    expect(card.dataset).not.toHaveProperty("dismissed");
  });

  it("shows the card again once the icon is pointed at or focused afresh", () => {
    const { mark, card, doc } = setUp();
    mark.focused = true;
    escape(doc);
    mark.dispatchEvent(new Event("focus"));
    expect(card.dataset).not.toHaveProperty("dismissed");
    escape(doc);
    mark.dispatchEvent(new Event("mouseenter"));
    expect(card.dataset).not.toHaveProperty("dismissed");
  });
});

describe("the season card's styles", () => {
  const css = compile(path.join(SRC, "popup/styles/popup.scss")).css;
  /** Each rule's selectors and body, for the rules naming `.season-card`. */
  const rules = [...css.matchAll(/([^{}]*\.season-card[^{}]*)\{([^}]*)\}/g)].map(([, selectors, body]) => ({
    selectors: selectors.split(",").map((selector) => selector.trim()),
    body,
  }));
  const shows = rules.filter(({ body }) => /visibility:\s*visible/.test(body));

  it("shows while the pointer is on the card itself, which takes the pointer", () => {
    expect(shows.flatMap(({ selectors }) => selectors)).toContain(".season-card:hover:not([data-dismissed])");
    const base = rules.find(({ selectors }) => selectors.includes(".season-card"));
    expect(base?.body).not.toMatch(/pointer-events:\s*none/);
  });

  it("never shows once Escape has put it away", () => {
    const showing = shows.flatMap(({ selectors }) => selectors);
    expect(showing.length).toBeGreaterThan(0);
    for (const selector of showing) expect(selector).toContain(":not([data-dismissed])");
  });

  it("rings the focused icon in the accent's darker step, which keeps 3:1 on white", () => {
    const focus = [...css.matchAll(/([^{}]*\.header__icon:focus-visible[^{}]*)\{([^}]*)\}/g)].map(([, , body]) => body);
    expect(focus.join("")).toMatch(/outline:\s*2px solid var\(--tg-accent-hover\)/);
  });

  it("writes its days in the text's colour, not the accent", () => {
    const when = rules.find(({ selectors }) => selectors.includes(".season-card__when"));
    expect(when?.body).toMatch(/color:\s*var\(--tg-text\)/);
  });
});
