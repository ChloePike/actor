import en from "./locales/en.json" with { type: "json" };
import meta from "./locales/meta.json" with { type: "json" };
import zhCN from "./locales/zh-CN.json" with { type: "json" };

/** Every locale is registered here (catalog + native name in meta.json). zh-CN is the reference catalog; every other locale must have the same keys (checked in tests). */
export type MessageKey = keyof typeof zhCN;
export type Catalog = Record<MessageKey, string>;

export const LOCALES = {
  "zh-CN": { ...meta["zh-CN"], catalog: zhCN as Catalog },
  en: { ...meta.en, catalog: en as Catalog },
} as const;

export type Locale = keyof typeof LOCALES;
export const DEFAULT_LOCALE: Locale = "zh-CN";

export function resolveLocale(input: string | null | undefined): Locale {
  if (!input) return DEFAULT_LOCALE;
  if (input in LOCALES) return input as Locale;
  const base = input.split("-")[0];
  const hit = (Object.keys(LOCALES) as Locale[]).find((l) => l.split("-")[0] === base);
  return hit ?? DEFAULT_LOCALE;
}

export type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string;

/**
 * A message may list plural forms as "one|other" (English "{n} vote|{n} votes"); the numeric `n` picks the form
 * through Intl.PluralRules. Locales without plural forms (Chinese) write one form. `overrides` is copy edited in the
 * admin console, laid over the bundled catalog.
 */
export function createT(locale: Locale, overrides?: Partial<Record<string, string>>): Translate {
  const cat = overrides ? { ...LOCALES[locale].catalog, ...overrides } : LOCALES[locale].catalog;
  const fallback = LOCALES[DEFAULT_LOCALE].catalog;
  const plural = new Intl.PluralRules(locale);
  return (key, vars) => {
    let s = cat[key] ?? fallback[key] ?? key;
    if (s.includes("|")) {
      const forms = s.split("|");
      s = typeof vars?.n === "number" && plural.select(vars.n) === "one" ? forms[0]! : forms[forms.length - 1]!;
    }
    if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
    return s;
  };
}
