import en from "./locales/en.json" with { type: "json" };
import meta from "./locales/meta.json" with { type: "json" };
import zhCN from "./locales/zh-CN.json" with { type: "json" };

import { DEFAULT_LOCALE, translator, type Catalog, type Locale, type Translate } from "./base.ts";

export * from "./base.ts";

/** Every locale with its catalog (servers and the admin console); the web app loads one through `./catalogs`. */
export const LOCALES = {
  "zh-CN": { ...meta["zh-CN"], catalog: zhCN as Catalog },
  en: { ...meta.en, catalog: en as Catalog },
} as const satisfies Record<Locale, unknown>;

export function createT(locale: Locale, overrides?: Partial<Record<string, string>>): Translate {
  return translator(locale, LOCALES[locale].catalog, overrides, LOCALES[DEFAULT_LOCALE].catalog);
}
