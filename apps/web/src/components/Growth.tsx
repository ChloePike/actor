import type { PostView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { NameLine } from "@app/ui";

export function Stat({ label, value, hint }: { label: string; value: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="stat">
      <div className="stat__label">{label}</div>
      <div className="stat__value">{value}</div>
      <div className="stat__hint">{hint ?? " "}</div>
    </div>
  );
}

/** One series per day; each column carries its value as a tooltip and in the accessible label. A week is labelled
 * per column (weekday, the last one "today"); longer ranges only at both ends. */
export function DailyBars({ label, items }: { label: string; items: Array<{ day: string; value: number }> }) {
  const t = useT();
  const max = Math.max(1, ...items.map((i) => i.value));
  const first = items[0];
  const last = items[items.length - 1];
  const week = items.length <= 7;
  const weekday = new Intl.DateTimeFormat(document.documentElement.lang || undefined, { weekday: "short", timeZone: "UTC" });
  return (
    <>
      <div className="page-section muted" style={{ fontSize: 12, paddingBottom: 0 }}>{label}</div>
      <div className={week ? "bars bars--week" : "bars"} role="list" aria-label={label}>
        {items.map((i) => (
          <div key={i.day} className="bars__col" role="listitem" title={`${i.day}: ${i.value.toLocaleString()}`} aria-label={`${i.day}: ${i.value}`}>
            <div className="bars__bar" style={{ height: `${(i.value / max) * 100}%` }} />
          </div>
        ))}
      </div>
      {week ? (
        <div className="bars__axis bars__axis--week">
          {items.map((i, n) => <span key={i.day}>{i === last ? t("common.today") : n === items.length - 2 ? t("common.yesterday") : weekday.format(Date.parse(i.day))}</span>)}
        </div>
      ) : first && last ? (
        <div className="bars__axis"><span>{first.day.slice(5)}</span>{last !== first ? <span>{last.day.slice(5)}</span> : null}</div>
      ) : null}
    </>
  );
}

/** Fills every UTC day between the first and the last with zero */
export function fillDays<T extends { day: string }>(rows: T[], from: number, to: number, pick: (r: T) => number): Array<{ day: string; value: number }> {
  const by = new Map(rows.map((r) => [r.day, pick(r)]));
  const out: Array<{ day: string; value: number }> = [];
  for (let t = from - (from % 86_400_000); t <= to; t += 86_400_000) {
    const day = new Date(t).toISOString().slice(0, 10);
    out.push({ day, value: by.get(day) ?? 0 });
  }
  return out;
}

export function PostLine({ post }: { post: PostView }) {
  return (
    <div className="row page-section" style={{ borderBottom: "1px solid var(--line)" }}>
      {post.media[0] ? <img src={post.media[0].poster ?? post.media[0].url} alt="" width={56} height={56} style={{ borderRadius: 10, objectFit: "cover" }} /> : null}
      <div className="grow">
        <NameLine name={post.author.displayName} verified={post.author.verified} ai={post.author.kind === "character"} />
        <div className="muted" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{post.text}</div>
      </div>
    </div>
  );
}
