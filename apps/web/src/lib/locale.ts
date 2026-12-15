import { resolveLocale, type Locale } from "@app/i18n";

export function initialLocale(): Locale {
  try {
    const saved = localStorage.getItem("locale");
    if (saved) return resolveLocale(saved);
  } catch {
    /* ignore */
  }
  return resolveLocale(navigator.language);
}

export function saveLocale(l: Locale): void {
  try {
    localStorage.setItem("locale", l);
  } catch {
    /* ignore */
  }
  document.documentElement.lang = l;
}
