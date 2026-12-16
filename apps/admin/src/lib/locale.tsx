import { DEFAULT_LOCALE, LOCALES, type Locale } from "@app/i18n";
import { I18nProvider, useLocale } from "@app/i18n/react";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

const STORAGE_KEY = "locale";
const SetLocale = createContext<(l: Locale) => void>(() => undefined);

function stored(): Locale {
  const v = localStorage.getItem(STORAGE_KEY);
  return v && v in LOCALES ? (v as Locale) : DEFAULT_LOCALE;
}

/** The console language: the stored choice, else the default (the team's language); changing it re-renders in place. */
export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState<Locale>(stored);
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  const choose = (l: Locale) => {
    localStorage.setItem(STORAGE_KEY, l);
    setLocale(l);
  };
  return (
    <SetLocale.Provider value={choose}>
      <I18nProvider locale={locale}>{children}</I18nProvider>
    </SetLocale.Provider>
  );
}

export function LanguageSwitch() {
  const locale = useLocale();
  const choose = useContext(SetLocale);
  return (
    <div className="adm-lang" role="group" aria-label={LOCALES[locale].name}>
      {(Object.keys(LOCALES) as Locale[]).map((l) => (
        <button key={l} type="button" lang={l} aria-pressed={l === locale} onClick={() => choose(l)}>{LOCALES[l].name}</button>
      ))}
    </div>
  );
}
