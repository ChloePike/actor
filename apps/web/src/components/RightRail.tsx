import type { AccountCard, Page, TopicView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, NameLine, SearchField } from "@app/ui";
import { Link, useMatch, useNavigate } from "react-router";
import { useState } from "react";
import { compactNumber } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { FollowButton } from "./AccountRow.tsx";
import { LegalLinks } from "./Legal.tsx";

function RailAccount({ account }: { account: AccountCard }) {
  const href = `/u/${account.username}`;
  return (
    <div className="rail-account">
      <Link to={href}>
        <Avatar src={account.avatar} size={40} alt={account.displayName} />
      </Link>
      <Link to={href} className="grow">
        <NameLine name={account.displayName} verified={account.verified} ai={account.kind === "character"} />
        <span className="rail-muted ellipsis">@{account.username}</span>
      </Link>
      {account.following !== null ? <FollowButton accountId={account.id} initial={account.following ? "following" : "none"} outline /> : null}
    </div>
  );
}

/**
 * Desktop-only right column: search, suggested follows (on a Character's profile its similar Characters, board
 * Profile), trending topics and the legal links.
 */
export function RightRail() {
  const t = useT();
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const topics = useApi<Page<TopicView>>(["explore", "topics", "rail"], "/explore/topics?limit=5");
  const items = topics.data?.items ?? [];
  const username = useMatch("/u/:username/*")?.params.username;
  const similar = useApi<{ items: AccountCard[] }>(["profile", username, "similar"], `/accounts/u/${username}/similar?limit=3`, !!username);
  const suggested = useApi<{ items: AccountCard[] }>(["explore", "suggested", "rail"], "/explore/suggested?limit=3");
  const alike = similar.data?.items ?? [];
  const people = alike.length ? alike : (suggested.data?.items ?? []);
  return (
    <div>
      <form onSubmit={(e) => { e.preventDefault(); if (q.trim()) navigate(`/explore?q=${encodeURIComponent(q.trim())}`); }}>
        <SearchField placeholder={t("explore.search")} value={q} onChange={setQ} />
      </form>
      {people.length ? (
        <section>
          <h2 className="rail-title">{t(alike.length ? "rail.similar" : "rail.suggested")}</h2>
          {people.map((a) => <RailAccount key={a.id} account={a} />)}
          <div className="rail-sep" aria-hidden />
        </section>
      ) : null}
      <section>
        <h2 className="rail-title" style={people.length ? { marginTop: 12 } : undefined}>{t("rail.trending")}</h2>
        {topics.isPending ? null : items.length ? (
          items.map((topic) => (
            <Link key={topic.tag} to={`/t/${encodeURIComponent(topic.tag)}`} className="rail-topic">
              <span className="ellipsis" dir="auto">#{topic.tag}</span>
              <span className="rail-muted">{t("explore.topicPosts", { n: compactNumber(topic.posts) })}</span>
            </Link>
          ))
        ) : (
          <p className="rail-muted" style={{ margin: 0 }}>{t("rail.trendingEmpty")}</p>
        )}
      </section>
      <footer className="rail-footer">
        <LegalLinks />
      </footer>
    </div>
  );
}
