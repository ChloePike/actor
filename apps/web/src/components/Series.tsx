import type { DramaPricing, SeriesCard as SeriesCardData } from "@app/contracts";
import type { Translate } from "@app/i18n";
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

/** One line describing a series' pricing (series page, studio list) */
export function pricingLine(t: Translate, p: DramaPricing): string {
  if (p.mode === "free") return t("drama.pricing.free");
  if (p.mode === "series_only") return t("drama.pricing.seriesOnly", { price: p.seriesPrice });
  const each = t("drama.pricing.perEpisode", { n: p.freeEpisodes, price: p.pricePerEpisode });
  return p.seriesPrice === undefined ? each : `${each} · ${t("drama.pricing.wholeSeries", { price: p.seriesPrice })}`;
}
