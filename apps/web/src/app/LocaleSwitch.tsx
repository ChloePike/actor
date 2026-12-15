import type { Locale } from "@app/i18n";
import { I18nProvider } from "@app/i18n/react";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api } from "../lib/api.ts";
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
  // Copy edited in the admin console, laid over the bundled catalog; the bundled copy shows until it loads or if it fails.
  const [overrides, setOverrides] = useState<{ locale: Locale; values: Record<string, string> } | null>(null);
  useEffect(() => {
    let live = true;
    api<{ values: Record<string, string> }>(`/copy/${locale}`).then((r) => live && setOverrides({ locale, values: r.values }), () => undefined);
    return () => {
      live = false;
    };
  }, [locale]);
  const switchLocale = useCallback((l: Locale) => {
    document.documentElement.lang = l;
    setLocale(l);
  }, []);
  return (
    <SwitchContext.Provider value={switchLocale}>
      <I18nProvider locale={locale} overrides={overrides?.locale === locale ? overrides.values : undefined}>{children}</I18nProvider>
    </SwitchContext.Provider>
  );
}

export function useLocaleSwitch(): (l: Locale) => void {
  return useContext(SwitchContext);
}
