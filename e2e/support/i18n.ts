import { createT, LOCALES, type MessageKey } from "../../packages/i18n/src/index.ts";

/** Copy as the app renders it; specs select by catalog key so copy edits do not break them. */
export const t = createT("en");
export const tZh = createT("zh-CN");
export type { MessageKey };

/** Exact-match regex for a catalog string (Playwright name matching is substring by default). */
export const exact = (key: MessageKey, vars?: Record<string, string | number>) => new RegExp(`^${escape(t(key, vars))}$`);
export const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A locale's native name, as the language picker shows it */
export const localeName = (l: keyof typeof LOCALES) => LOCALES[l].name;
