import type { ThemeSelection } from "../constants/settingsOptions";

// The theme is the account's, but it arrives from the server only after the app has started: kept in this browser
// too, the first paint is already in it, rather than light and then dark. index.html reads the same key, before the
// app's script loads, to paint the page background.
export const THEME_STORAGE_KEY = "thingport_theme";

export function readCachedTheme(): ThemeSelection | null {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return stored === "light" || stored === "dark" || stored === "system" ? stored : null;
  } catch {
    return null;
  }
}

export function storeCachedTheme(theme: ThemeSelection) {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {}
}

// index.html paints <html> dark before the app runs; inline, that would outlast a switch to light. So the app keeps the
// background in step with the theme shown, and clears index.html's color-scheme, which the app doesn't otherwise set.
export function paintPageRoot(background: string) {
  const style = document.documentElement.style;
  style.background = background;
  style.colorScheme = "";
}
