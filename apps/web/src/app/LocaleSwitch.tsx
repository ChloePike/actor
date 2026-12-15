import type { Locale } from "@app/i18n";
import { I18nProvider } from "@app/i18n/react";
import { createContext, useContext, useState, type ReactNode } from "react";
import { initialLocale } from "../lib/locale.ts";

const SwitchContext = createContext<(l: Locale) => void>(() => {});

/** Owns the active locale; all copy is resolved through @app/i18n. */
export function LocaleRoot({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState<Locale>(initialLocale);
  return (
    <SwitchContext.Provider value={setLocale}>
      <I18nProvider locale={locale}>{children}</I18nProvider>
    </SwitchContext.Provider>
  );
}

export function useLocaleSwitch(): (l: Locale) => void {
  return useContext(SwitchContext);
}
