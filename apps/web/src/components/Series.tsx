import type { SeriesCard as SeriesCardData } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Skeleton } from "@app/ui";
import { Link } from "react-router";

export function SeriesCard({ series }: { series: SeriesCardData }) {
  const t = useT();
  return (
    <Link to={`/s/${series.id}`}>
      <div className="series-card__cover" style={{ backgroundImage: series.cover ? `url("${series.cover}")` : undefined }} />
      <div className="series-card__title">{series.title}</div>
      <div className="muted" style={{ fontSize: 13 }}>
        {t("drama.episodes", { n: series.episodes })} · {series.pricing.mode === "free" ? t("drama.free") : t("drama.paid")}
      </div>
    </Link>
  );
}

export function SeriesGrid({ items }: { items: SeriesCardData[] }) {
  return (
    <div className="series-grid">
      {items.map((s) => (
        <SeriesCard key={s.id} series={s} />
      ))}
    </div>
  );
}

export function SeriesGridSkeleton() {
  return (
    <div className="series-grid" aria-hidden>
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="stack" style={{ gap: 6 }}>
          <div className="series-card__cover" />
          <Skeleton width="80%" />
        </div>
      ))}
    </div>
  );
}
