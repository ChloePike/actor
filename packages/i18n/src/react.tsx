import { createContext, useContext, useMemo, type ReactNode } from "react";
import { createT, DEFAULT_LOCALE, type Locale, type Translate } from "./index.ts";

const I18nContext = createContext<{ locale: Locale; t: Translate }>({ locale: DEFAULT_LOCALE, t: createT(DEFAULT_LOCALE) });

export function I18nProvider({ locale, overrides, children }: { locale: Locale; overrides?: Partial<Record<string, string>>; children: ReactNode }) {
  const value = useMemo(() => ({ locale, t: createT(locale, overrides) }), [locale, overrides]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useT(): Translate {
  return useContext(I18nContext).t;
}

export function useLocale(): Locale {
  return useContext(I18nContext).locale;
}
