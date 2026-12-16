import type { Catalog, Locale } from "@app/i18n/base";
import { loadCatalog } from "@app/i18n/catalogs";
import { I18nProvider } from "@app/i18n/react";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api } from "../lib/api.ts";
import { initialLocale } from "../lib/locale.ts";

const SwitchContext = createContext<(l: Locale) => void>(() => {});

// Only the active locale's catalog is downloaded. The first one is asked for as this module loads, alongside the
// route's chunk and data (the router starts those at creation), so it adds no round trip of its own.
const catalogs = new Map<Locale, Promise<Catalog>>();
function catalogFor(l: Locale): Promise<Catalog> {
  let p = catalogs.get(l);
  if (!p) catalogs.set(l, (p = loadCatalog[l]()));
  return p;
}
void catalogFor(initialLocale());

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
  const [catalog, setCatalog] = useState<{ locale: Locale; catalog: Catalog } | null>(null);
  useEffect(() => {
    let live = true;
    catalogFor(locale).then((c) => live && setCatalog({ locale, catalog: c }), () => undefined);
    return () => {
      live = false;
    };
  }, [locale]);
  const switchLocale = useCallback((l: Locale) => {
    document.documentElement.lang = l;
    setLocale(l);
  }, []);
  // Switching keeps the current copy on screen until the new catalog is in
  if (!catalog) return null;
  return (
    <SwitchContext.Provider value={switchLocale}>
      <I18nProvider locale={catalog.locale} catalog={catalog.catalog} overrides={overrides?.locale === catalog.locale ? overrides.values : undefined}>{children}</I18nProvider>
    </SwitchContext.Provider>
  );
}

export function useLocaleSwitch(): (l: Locale) => void {
  return useContext(SwitchContext);
}
