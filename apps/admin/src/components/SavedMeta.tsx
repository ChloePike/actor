import { useT } from "@app/i18n/react";
import { useLastSaved } from "../lib/config.ts";
import { useShortDate } from "../lib/format.ts";
import { useCan } from "../lib/session.tsx";

/** Header meta of config pages: "applies at once · last saved 14:20 · ops_lin", the last part from the audit log; no keys = any key */
export function SavedMeta({ keys = [] }: { keys?: readonly string[] }) {
  const t = useT();
  const short = useShortDate();
  const saved = useLastSaved(keys, useCan("config")).data;
  const parts = [t("admin.saved.live")];
  if (saved) parts.push(t("admin.saved.at", { at: short(saved.at) }), saved.by.username ?? saved.by.id);
  return <>{parts.join(" · ")}</>;
}
