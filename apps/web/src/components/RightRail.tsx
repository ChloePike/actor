import type { AccountCard, Page, TopicView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { SearchField } from "@app/ui";
import { useNavigate } from "react-router";
import { useState } from "react";
import { useApi } from "../lib/hooks.ts";
import { AccountCardRow, TopicRow } from "./Explore.tsx";
import { LegalLinks } from "./Legal.tsx";

/** Desktop-only right column: search, suggested follows, trending topics and the legal links. */
export function RightRail() {
  const t = useT();
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const topics = useApi<Page<TopicView>>(["explore", "topics", "rail"], "/explore/topics?limit=5");
  const items = topics.data?.items ?? [];
  const suggested = useApi<{ items: AccountCard[] }>(["explore", "suggested", "rail"], "/explore/suggested?limit=3");
  const people = suggested.data?.items ?? [];
  return (
    <div>
      <form onSubmit={(e) => { e.preventDefault(); if (q.trim()) navigate(`/explore?q=${encodeURIComponent(q.trim())}`); }}>
        <SearchField placeholder={t("explore.search")} value={q} onChange={setQ} />
      </form>
      {people.length ? (
        <section className="rail-card">
          <div className="rail-card__title">{t("rail.suggested")}</div>
          {people.map((a) => <AccountCardRow key={a.id} account={a} compact />)}
        </section>
      ) : null}
      <section className="rail-card">
        <div className="rail-card__title">{t("rail.trending")}</div>
        {topics.isPending ? null : items.length ? items.map((topic) => <TopicRow key={topic.tag} topic={topic} />) : <p className="muted" style={{ margin: 0 }}>{t("rail.trendingEmpty")}</p>}
      </section>
      <footer className="rail-footer">
        <LegalLinks />
      </footer>
    </div>
  );
}
