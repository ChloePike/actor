import type { Locale } from "@app/i18n";
import { I18nProvider } from "@app/i18n/react";
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { initialLocale } from "../lib/locale.ts";

const SwitchContext = createContext<(l: Locale) => void>(() => {});

/** Owns the active locale; all copy is resolved through @app/i18n. */
export function LocaleRoot({ children }: { children: ReactNode }) {
  // <html lang> drives the Intl formatters (lib/format.ts), so it is set before the first render of the children.
  const [locale, setLocale] = useState<Locale>(() => {
    const l = initialLocale();
    document.documentElement.lang = l;
    return l;
  });
  const switchLocale = useCallback((l: Locale) => {
    document.documentElement.lang = l;
    setLocale(l);
  }, []);
  return (
    <SwitchContext.Provider value={switchLocale}>
      <I18nProvider locale={locale}>{children}</I18nProvider>
    </SwitchContext.Provider>
  );
}

export function useLocaleSwitch(): (l: Locale) => void {
  return useContext(SwitchContext);
}
