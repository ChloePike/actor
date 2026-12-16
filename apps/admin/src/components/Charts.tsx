import { useT } from "@app/i18n/react";
import type { MessageKey } from "@app/i18n";
import { useState, type ReactNode } from "react";
import { utcDay } from "../lib/config.ts";
import { Input, SegmentedControl, StatCard } from "../ui/index.ts";

/** Headline number with a short caption (dashboard and cost pages) */
export function Stat({ label, value, note }: { label: string; value: ReactNode; note?: ReactNode }) {
  return <StatCard label={label} value={value} note={note} />;
}

/**
 * One series of daily values as columns. Each column carries its day and value as a tooltip and an accessible label;
 * the pages show the same numbers in a table, so the chart is never the only way to read them.
 */
export function Bars({ title, points, format }: { title: string; points: Array<{ label: string; value: number }>; format: (n: number) => string }) {
  const max = Math.max(1, ...points.map((p) => p.value));
  return (
    <figure className={points.length > 14 ? "adm-bars adm-bars--dense" : "adm-bars"} aria-label={title}>
      <figcaption className="adm-bars__title">{title}</figcaption>
      <div className="adm-bars__plot">
        {points.map((p) => (
          <div key={p.label} className="adm-bars__col" title={`${p.label}: ${format(p.value)}`} aria-label={`${p.label}: ${format(p.value)}`} role="img">
            <div className="adm-bars__bar" style={{ height: `${(p.value / max) * 100}%` }} />
          </div>
        ))}
      </div>
      {points.length > 14 ? (
        <div className="adm-bars__axis">
          <span>{points[0]?.label}</span>
          <span>{points[points.length - 1]?.label}</span>
        </div>
      ) : (
        <div className="adm-bars__axis adm-bars__axis--each">
          {points.map((p) => <span key={p.label}>{p.label.slice(5)}</span>)}
        </div>
      )}
    </figure>
  );
}

export const RANGES = [
  { days: 1, label: "admin.range.today" },
  { days: 7, label: "admin.range.7d" },
  { days: 30, label: "admin.range.30d" },
] as const satisfies ReadonlyArray<{ days: number; label: MessageKey }>;

const DAY_MS = 86_400_000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A range of UTC days: the last 1, 7 or 30 days, or custom dates (at most maxDays, as the API allows).
 * from/to are null while custom dates are incomplete or out of bounds; the picker goes in the page header.
 */
export function useDayRange(maxDays: number) {
  const t = useT();
  const [preset, setPreset] = useState<1 | 7 | 30 | "custom">(7);
  const today = utcDay(Date.now());
  const [custom, setCustom] = useState({ from: utcDay(Date.now() - 29 * DAY_MS), to: today });
  const span = (Date.parse(custom.to) - Date.parse(custom.from)) / DAY_MS;
  const customOk = DAY_RE.test(custom.from) && DAY_RE.test(custom.to) && span >= 0 && span < maxDays;
  const range = preset === "custom" ? (customOk ? custom : null) : { from: utcDay(Date.now() - (preset - 1) * DAY_MS), to: today };
  const picker = (
    <>
      <SegmentedControl
        items={[...RANGES.map((r) => ({ key: String(r.days), label: t(r.label) })), { key: "custom", label: t("admin.range.custom") }]}
        value={String(preset)}
        onChange={(k) => setPreset(k === "custom" ? "custom" : (Number(k) as 1 | 7 | 30))}
      />
      {preset === "custom" ? (
        <span className="adm-dates">
          <Input type="date" aria-label={t("admin.export.from")} value={custom.from} max={custom.to} onChange={(v) => setCustom({ ...custom, from: v })} />
          <span aria-hidden>–</span>
          <Input type="date" aria-label={t("admin.export.to")} value={custom.to} min={custom.from} max={today} onChange={(v) => setCustom({ ...custom, to: v })} />
        </span>
      ) : null}
    </>
  );
  return { from: range?.from ?? null, to: range?.to ?? null, picker };
}
