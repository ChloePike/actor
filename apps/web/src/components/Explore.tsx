import type { AccountCard, GrowthPeriod, SeriesCard, SeriesView, TopicView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, NameLine } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api, isSignedIn } from "../lib/api.ts";
import { compactNumber } from "../lib/format.ts";
import { FollowButton } from "./AccountRow.tsx";

function Rank({ n }: { n: number }) {
  return <span className="rank">{n}</span>;
}

/**
 * Account in rankings, search results and suggestions; the follow button only shows for signed-in viewers.
 * As on the boards, a ranked row (Trending) has the rank instead of the avatar and a solid follow button, and a
 * search row the avatar and handle with an outline one. growth: rising ranking, over `period` when given. compact: no bio.
 */
export function AccountCardRow({ account, rank, growth, period, compact }: { account: AccountCard; rank?: number; growth?: number; period?: GrowthPeriod; compact?: boolean }) {
  const t = useT();
  const href = `/u/${account.username}`;
  const follow = account.following !== null ? <FollowButton accountId={account.id} initial={account.following ? "following" : "none"} outline={!rank} /> : null;
  if (rank) {
    return (
      <div className="list-row rank-row">
        <Rank n={rank} />
        <Link to={href} className="grow rank-row__body">
          <NameLine name={account.displayName} verified={account.verified} ai={account.kind === "character"} />
          <span className="rank-row__sub">{growth !== undefined ? t(period ? `explore.growthBy.${period}` : "explore.growth", { n: growth.toLocaleString() }) : t("explore.followers", { n: compactNumber(account.followers) })}</span>
        </Link>
        {follow}
      </div>
    );
  }
  return (
    <div className="account-row">
      <Link to={href}>
        <Avatar src={account.avatar} size={40} alt={account.displayName} />
      </Link>
      <Link to={href} className="grow" style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", minWidth: 0 }}>
        <NameLine name={account.displayName} verified={account.verified} ai={account.kind === "character"} />
        <span className="muted ellipsis" style={{ fontSize: 14, lineHeight: "20px", maxWidth: "100%" }}>@{account.username}</span>
        {account.bio && !compact ? <span className="ellipsis" style={{ fontSize: 14, lineHeight: "20px", maxWidth: "100%" }} dir="auto">{account.bio}</span> : null}
      </Link>
      {follow}
    </div>
  );
}

/** Topic in rankings and search; `kind` adds "· Topic" where rows of several kinds mix (Explore's trending list). */
export function TopicRow({ topic, rank, kind }: { topic: TopicView; rank?: number; kind?: boolean }) {
  const t = useT();
  return (
    <Link to={`/t/${encodeURIComponent(topic.tag)}`} className="list-row rank-row">
      {rank ? <Rank n={rank} /> : null}
      <span className="grow rank-row__body">
        <b className="ellipsis" dir="auto">#{topic.tag}</b>
        <span className="rank-row__sub">
          {t("explore.topicPosts", { n: compactNumber(topic.posts) })}
          {kind ? ` · ${t("explore.kindTopic")}` : null}
        </span>
      </span>
    </Link>
  );
}

export function SeriesRankRow({ series, rank }: { series: SeriesCard; rank?: number }) {
  const t = useT();
  return (
    <Link to={`/s/${series.id}`} className="list-row">
      {rank ? <Rank n={rank} /> : null}
      <span className="series-card__cover" style={{ width: 54, flex: "none", backgroundImage: series.cover ? `url("${series.cover}")` : undefined }} />
      <span className="grow" style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
        <b className="ellipsis" dir="auto">{series.title}</b>
        <span className="muted ellipsis" style={{ fontSize: 13 }}>{series.lead.displayName}</span>
        <span className="muted" style={{ fontSize: 13 }}>
          {t("drama.episodes", { n: series.episodes })} · {series.pricing.mode === "free" ? t("drama.free") : t("drama.paid")}
        </span>
      </span>
    </Link>
  );
}

/** Series in search results, with a follow toggle for signed-in viewers */
export function SeriesSearchRow({ series }: { series: SeriesView }) {
  const t = useT();
  const [following, setFollowing] = useState(series.following);
  const follow = useMutation({
    mutationFn: (on: boolean) => api(`/drama/series/${series.id}/follow`, { method: on ? "PUT" : "DELETE" }),
    onMutate: setFollowing,
    onError: (_e, on) => setFollowing(!on),
  });
  return (
    <div className="list-row">
      <Link to={`/s/${series.id}`} className="series-card__cover" style={{ width: 54, flex: "none", backgroundImage: series.cover ? `url("${series.cover}")` : undefined }} aria-label={series.title} />
      <Link to={`/s/${series.id}`} className="grow" style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
        <b className="ellipsis" dir="auto">{series.title}</b>
        <span className="muted ellipsis" style={{ fontSize: 13 }}>{t("drama.starring", { name: series.lead.displayName })}</span>
        <span className="muted" style={{ fontSize: 13 }}>
          {t("drama.episodes", { n: series.episodes })} · {series.pricing.mode === "free" ? t("drama.free") : t("drama.paid")}
        </span>
      </Link>
      {isSignedIn() ? (
        <Button size="sm" variant={following ? "secondary" : "primary"} disabled={follow.isPending} onClick={() => follow.mutate(!following)}>
          {t(following ? "drama.unfollow" : "drama.follow")}
        </Button>
      ) : null}
    </div>
  );
}
