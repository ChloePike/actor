import { useT } from "@app/i18n/react";
import type { MessageKey } from "@app/i18n";
import { Chip } from "@app/ui";
import type { ReactNode } from "react";

/** Headline number with a short caption (dashboard and cost pages) */
export function Stat({ label, value, note }: { label: string; value: ReactNode; note?: ReactNode }) {
  return (
    <div className="adm-stat">
      <div className="adm-stat__label">{label}</div>
      <div className="adm-stat__value">{value}</div>
      {note ? <div className="adm-stat__note">{note}</div> : null}
    </div>
  );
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

export function RangeChips({ days, onChange }: { days: number; onChange: (d: 1 | 7 | 30) => void }) {
  const t = useT();
  return (
    <>
      {RANGES.map((r) => (
        <Chip key={r.days} selected={days === r.days} onClick={() => onChange(r.days)}>{t(r.label)}</Chip>
      ))}
    </>
  );
}
