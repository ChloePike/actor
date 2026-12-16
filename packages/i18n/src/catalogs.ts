import type { Catalog, Locale } from "./base.ts";

/** One chunk per locale: the web app downloads only the catalog it shows. */
export const loadCatalog: Record<Locale, () => Promise<Catalog>> = {
  "zh-CN": () => import("./locales/zh-CN.json").then((m) => m.default as Catalog),
  en: () => import("./locales/en.json").then((m) => m.default as Catalog),
};
