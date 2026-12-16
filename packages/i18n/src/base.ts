import type zhCN from "./locales/zh-CN.json";
import meta from "./locales/meta.json" with { type: "json" };

/**
 * Everything about locales except the catalogs, so the web app can load only the active one (`./catalogs`).
 * zh-CN is the reference catalog; every other locale must have the same keys (checked in tests).
 */
export type MessageKey = keyof typeof zhCN;
export type Catalog = Record<MessageKey, string>;
export type Locale = keyof typeof meta;
export const LOCALE_META = meta;
export const DEFAULT_LOCALE: Locale = "zh-CN";

export function resolveLocale(input: string | null | undefined): Locale {
  if (!input) return DEFAULT_LOCALE;
  if (input in meta) return input as Locale;
  const base = input.split("-")[0];
  const hit = (Object.keys(meta) as Locale[]).find((l) => l.split("-")[0] === base);
  return hit ?? DEFAULT_LOCALE;
}

export type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string;

/**
 * A message may list plural forms as "one|other" (English "{n} vote|{n} votes"); the numeric `n` picks the form
 * through Intl.PluralRules. Locales without plural forms (Chinese) write one form. `overrides` is copy edited in the
 * admin console, laid over the catalog; `fallback` answers keys the catalog lacks.
 */
export function translator(locale: Locale, catalog: Partial<Catalog>, overrides?: Partial<Record<string, string>>, fallback?: Partial<Catalog>): Translate {
  const cat: Partial<Record<string, string>> = overrides ? { ...catalog, ...overrides } : catalog;
  const plural = new Intl.PluralRules(locale);
  return (key, vars) => {
    let s = cat[key] ?? fallback?.[key] ?? key;
    if (s.includes("|")) {
      const forms = s.split("|");
      s = typeof vars?.n === "number" && plural.select(vars.n) === "one" ? forms[0]! : forms[forms.length - 1]!;
    }
    if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
    return s;
  };
}
