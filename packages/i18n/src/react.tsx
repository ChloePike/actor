import { createContext, useContext, useMemo, type ReactNode } from "react";
import { DEFAULT_LOCALE, translator, type Catalog, type Locale, type Translate } from "./base.ts";

const I18nContext = createContext<{ locale: Locale; t: Translate }>({ locale: DEFAULT_LOCALE, t: (key) => key });

/** `catalog` is the active locale's (the admin passes LOCALES[locale].catalog, the web app loads one through ./catalogs). */
export function I18nProvider({ locale, catalog, overrides, children }: { locale: Locale; catalog: Catalog; overrides?: Partial<Record<string, string>>; children: ReactNode }) {
  const value = useMemo(() => ({ locale, t: translator(locale, catalog, overrides) }), [locale, catalog, overrides]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useT(): Translate {
  return useContext(I18nContext).t;
}

export function useLocale(): Locale {
  return useContext(I18nContext).locale;
}
