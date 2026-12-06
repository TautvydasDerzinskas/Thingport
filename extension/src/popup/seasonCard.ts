// On the icon's seasonal days, a card under it saying which day it's dressed up for, what that day is, and the days
// it's on, shown while the icon is pointed at or focused, or the card itself pointed at; Escape puts it away. The web
// app's sidebar logo has the same (SeasonTooltip.tsx).

import { getLocale, t } from "../shared/i18n";
import { createIcon } from "../shared/icon";
import { formatSeasonDays, type SeasonDays } from "../shared/season";
import { dressMark, type SeasonalIcon } from "../shared/seasonalMark";

type Card = { mark: HTMLElement; days: SeasonDays; name: HTMLElement; about: HTMLElement; when: HTMLElement };
let card: Card | null = null;

function span(className: string): HTMLSpanElement {
  const el = document.createElement("span");
  el.className = className;
  return el;
}

/** Puts the card after `mark`, the dressed-up icon, and makes the icon focusable so the keyboard can open it too. */
export function addSeasonCard(mark: HTMLElement, icon: SeasonalIcon, days: SeasonDays): void {
  const root = span("season-card");
  root.id = "season-card";
  root.setAttribute("role", "tooltip");
  // The icon again, as large as the card allows, in the same dress.
  const picture = span("season-card__picture");
  const pictureIcon = span("season-card__icon");
  pictureIcon.append(createIcon());
  dressMark(pictureIcon, icon, "season-card__season");
  picture.append(pictureIcon);
  const text = span("season-card__text");
  const name = span("season-card__name");
  const about = span("season-card__about");
  const when = span("season-card__when");
  text.append(name, about, when);
  root.append(picture, text);
  mark.after(root);

  mark.tabIndex = 0;
  mark.setAttribute("role", "img");
  mark.setAttribute("aria-describedby", root.id);
  dismissWithEscape(mark, root);
  card = { mark, days, name, about, when };
  localizeSeasonCard();
}

type Hoverable = Pick<HTMLElement, "addEventListener" | "matches" | "dataset">;

/**
 * Escape hides the card while it shows, leaving focus and the pointer where they are, until the icon is pointed at or
 * focused afresh. It takes the key for itself first, as a menu does, so a view under it stays open (subview.ts).
 */
export function dismissWithEscape(
  mark: Hoverable,
  popover: Hoverable,
  doc: Pick<Document, "addEventListener"> = document,
): void {
  doc.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape" || event.defaultPrevented || "dismissed" in popover.dataset) return;
      if (!mark.matches(":hover, :focus-visible") && !popover.matches(":hover")) return;
      popover.dataset.dismissed = "";
      event.preventDefault();
    },
    { capture: true },
  );
  for (const type of ["mouseenter", "focus"]) mark.addEventListener(type, () => delete popover.dataset.dismissed);
}

/** Its words, and the days as the chosen language writes them, again: after the language changes. */
export function localizeSeasonCard(): void {
  if (!card) return;
  const { season } = card.days;
  card.name.textContent = t(`seasonName.${season}`);
  card.about.textContent = t(`seasonAbout.${season}`);
  card.when.textContent = formatSeasonDays(card.days, getLocale());
  card.mark.setAttribute("aria-label", card.name.textContent);
}
