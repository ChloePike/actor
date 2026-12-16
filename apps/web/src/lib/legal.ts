import type { LegalValues, PublicConfig } from "@app/contracts";
import { DEFAULT_LOCALE, type Locale } from "@app/i18n/base";
import { fillPlaceholders, LEGAL_DOCS, parseLegal, type LegalDoc, type LegalPlaceholder, type ParsedLegal } from "@app/i18n/legal";
import { useLocale } from "@app/i18n/react";
import { useQuery } from "@tanstack/react-query";
import { useApi } from "./hooks.ts";

// Each document is its own lazy chunk, bundled with the app: no API call, and the text matches the deployed version.
const files = import.meta.glob<string>("../../../../packages/i18n/src/legal/*/*.md", { query: "?raw", import: "default" });
const loaders = new Map(Object.entries(files).map(([path, load]) => [path.split("/legal/")[1]!, load]));

/** The loader for a document in the locale, else in the reference locale; null when the document does not exist. */
function loaderOf(locale: Locale, doc: LegalDoc) {
  return loaders.get(`${locale}/${doc}.md`) ?? loaders.get(`${DEFAULT_LOCALE}/${doc}.md`) ?? null;
}

/** Documents bundled with this build, in LEGAL_DOCS order */
export const AVAILABLE_DOCS: LegalDoc[] = LEGAL_DOCS.filter((d) => loaders.has(`${DEFAULT_LOCALE}/${d}.md`));

function placeholderValues(v: LegalValues | undefined): Partial<Record<LegalPlaceholder, string | number>> {
  if (!v) return {};
  return {
    service: v.service,
    company: v.company,
    address: v.address,
    jurisdiction: v.jurisdiction,
    contact_email: v.contactEmail,
    effective_date: v.effectiveDate,
    min_age: v.minAge,
    nsfw_age: v.nsfwAge,
    delete_undo_days: v.deleteUndoDays,
    export_days: v.exportDays,
  };
}

/**
 * A legal document in the app's language with the operator's details filled in. Pending until both the text and the
 * public config are in; if the config fails, unset values show as [name] rather than blocking the document.
 */
export function useLegalDoc(doc: LegalDoc) {
  const locale = useLocale();
  const load = loaderOf(locale, doc);
  const text = useQuery({ queryKey: ["legal", locale, doc], queryFn: () => load!(), enabled: !!load, staleTime: Infinity });
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const configSettled = !cfg.isPending;
  const data: ParsedLegal | undefined = text.data && configSettled ? parseLegal(fillPlaceholders(text.data, placeholderValues(cfg.data?.legal))) : undefined;
  return { exists: !!load, data, isPending: !!load && (text.isPending || !configSettled), error: text.error, refetch: text.refetch };
}
