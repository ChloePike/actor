import type { Page, TopicView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { SearchField } from "@app/ui";
import { useNavigate } from "react-router";
import { useState } from "react";
import { useApi } from "../lib/hooks.ts";
import { TopicRow } from "./Explore.tsx";

/** Desktop-only right column: search and trending topics. */
export function RightRail() {
  const t = useT();
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const topics = useApi<Page<TopicView>>(["explore", "topics", "rail"], "/explore/topics?limit=5");
  const items = topics.data?.items ?? [];
  return (
    <div>
      <form onSubmit={(e) => { e.preventDefault(); if (q.trim()) navigate(`/explore?q=${encodeURIComponent(q.trim())}`); }}>
        <SearchField placeholder={t("explore.search")} value={q} onChange={setQ} />
      </form>
      <section className="rail-card">
        <div className="rail-card__title">{t("rail.trending")}</div>
        {topics.isPending ? null : items.length ? items.map((topic) => <TopicRow key={topic.tag} topic={topic} />) : <p className="muted" style={{ margin: 0 }}>{t("rail.trendingEmpty")}</p>}
      </section>
    </div>
  );
}
