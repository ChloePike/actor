import { useT } from "@app/i18n/react";
import { SearchField } from "@app/ui";
import { useNavigate } from "react-router";
import { useState } from "react";

/** Desktop-only right column: search and suggestions. */
export function RightRail() {
  const t = useT();
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  return (
    <div>
      <form onSubmit={(e) => { e.preventDefault(); if (q.trim()) navigate(`/explore?q=${encodeURIComponent(q.trim())}`); }}>
        <SearchField placeholder={t("explore.search")} value={q} onChange={setQ} />
      </form>
      <section className="rail-card">
        <div className="rail-card__title">{t("rail.trending")}</div>
        <p className="muted" style={{ margin: 0 }}>{t("rail.trendingEmpty")}</p>
      </section>
    </div>
  );
}
