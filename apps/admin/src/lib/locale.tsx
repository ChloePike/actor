import { DEFAULT_LOCALE, LOCALES, type Locale } from "@app/i18n";
import { I18nProvider, useLocale } from "@app/i18n/react";
import { Icon, IconButton, SegmentedControl } from "../ui/index.ts";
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
      <I18nProvider locale={locale} catalog={LOCALES[locale].catalog}>{children}</I18nProvider>
    </SetLocale.Provider>
  );
}

/** Language buttons; compact (sidebar collapsed) is one icon button that switches to the next language */
export function LanguageSwitch({ compact }: { compact?: boolean }) {
  const locale = useLocale();
  const choose = useContext(SetLocale);
  const all = Object.keys(LOCALES) as Locale[];
  if (compact) {
    const next = all[(all.indexOf(locale) + 1) % all.length]!;
    return (
      <div className="adm-lang adm-lang--compact">
        <IconButton icon="language" label={LOCALES[next].name} lang={next} onClick={() => choose(next)} />
      </div>
    );
  }
  return (
    <div className="adm-lang" role="group" aria-label={LOCALES[locale].name}>
      <Icon name="language" />
      <SegmentedControl items={all.map((l) => ({ key: l, label: <span lang={l}>{LOCALES[l].name}</span> }))} value={locale} onChange={choose} />
    </div>
  );
}
