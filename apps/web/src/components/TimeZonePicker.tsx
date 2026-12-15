import { useT } from "@app/i18n/react";
import { Icon, MenuRow, SearchField } from "@app/ui";
import { useState } from "react";
import { deviceTimeZone } from "../lib/timezone.ts";

/** Most zones listed at once; the search narrows the rest. */
const ZONES_SHOWN = 30;

/** The current zone, this device's zone as a shortcut, and a search over every IANA zone. */
export function TimeZonePicker({ value, hint, onPick }: { value: string | null | undefined; hint: string; onPick: (zone: string) => void }) {
  const t = useT();
  const [query, setQuery] = useState("");
  const device = deviceTimeZone();
  const q = query.trim().toLowerCase().replace(/\s+/g, "_");
  const zones = q ? Intl.supportedValuesOf("timeZone").filter((z) => z.toLowerCase().includes(q)).slice(0, ZONES_SHOWN) : [];
  return (
    <>
      <MenuRow description={hint} trailing={<span className="muted">{value ?? t("settings.timeZoneNone")}</span>}>
        <span className="row"><Icon name="calendar" size={20} />{t("settings.timeZone")}</span>
      </MenuRow>
      {device && device !== value ? <MenuRow onClick={() => onPick(device)}>{t("settings.timeZoneDevice", { zone: device })}</MenuRow> : null}
      <div className="page-section">
        <SearchField label={t("settings.timeZoneSearch")} placeholder={t("settings.timeZoneSearch")} value={query} onChange={setQuery} />
      </div>
      {zones.map((z) => (
        <MenuRow key={z} onClick={() => { onPick(z); setQuery(""); }} trailing={z === value ? <Icon name="read" size={18} /> : null}>
          {z}
        </MenuRow>
      ))}
    </>
  );
}
