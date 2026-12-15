import type { ProfileView, SeriesView } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Avatar, Button, CreatorLine, IconButton, NameLine, Skeleton, Tabs, Tag } from "@app/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { AccountActions, shareLink, useBlockToggle } from "../components/AccountActions.tsx";
import { AccountSwitcher } from "../components/AccountSwitcher.tsx";
import { FollowButton } from "../components/AccountRow.tsx";
import { SeriesSearchRow } from "../components/Explore.tsx";
import { HighlightsRow } from "../components/Highlights.tsx";
import { PagedList } from "../components/PagedList.tsx";
import { PostCard } from "../components/Post.tsx";
import { PostList } from "../components/PostList.tsx";
import { CharacterCardView, KnownFollowers, NsfwGate, OwnedCharacters, ProfileFacts } from "../components/ProfileParts.tsx";
import { Empty, ErrorView, ListSkeleton } from "../components/States.tsx";
import { TipSheet } from "../components/TipSheet.tsx";
import { useSession } from "../lib/session.tsx";
import { api } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

function ProfileSkeleton() {
  return (
    <div aria-hidden>
      <div className="profile__banner" />
      <div className="profile__head stack">
        <Skeleton circle height={74} />
        <Skeleton width="40%" height={18} />
        <Skeleton width="25%" />
        <Skeleton width="90%" />
      </div>
    </div>
  );
}

type TabKey = "posts" | "drama" | "likes" | "bookmarks";

/** Same layout for humans and Characters; Characters add the AI mark, "created by" and their card, humans their Characters. */
export default function Profile() {
  const t = useT();
  const navigate = useNavigate();
  const { username = "" } = useParams();
  const [tab, setTab] = useState<TabKey>("posts");
  const [sheet, setSheet] = useState<"tip" | "switch" | null>(null);
  const [nsfwOk, setNsfwOk] = useState(false);
  const { signedIn, me } = useSession();
  const qc = useQueryClient();
  const q = useApi<ProfileView>(["profile", username], `/accounts/u/${username}`);
  // Following, blocking and muting change what the profile may show, so reload it and its tabs.
  const reload = () => void qc.invalidateQueries({ queryKey: ["profile", username] });
  const unblock = useBlockToggle(q.data?.id ?? "", reload);
  if (q.isPending) return <><PageHeader back title={`@${username}`} /><ProfileSkeleton /></>;
  if (q.error || !q.data) return <><PageHeader back title={`@${username}`} /><ErrorView error={q.error} onRetry={() => void q.refetch()} /></>;
  const p = q.data;
  const v = p.viewer;
  if (p.nsfw && !v.manages && !nsfwOk && me?.nsfwDisplay !== "show") {
    return <><PageHeader back title={`@${username}`} /><NsfwGate allowed={!!me?.nsfwAllowed} onContinue={() => setNsfwOk(true)} /></>;
  }
  const message = async () => {
    const { id } = await api<{ id: string }>("/chat/conversations", { method: "POST", body: { with: p.id } });
    navigate(`/messages/${id}`);
  };
  const tabs: TabKey[] = ["posts", "drama", ...(!p.likesPrivate || v.manages ? (["likes"] as const) : []), ...(v.isSelf ? (["bookmarks"] as const) : [])];
  const followState = v.following ? "following" : v.requested ? "requested" : "none";
  const editPath = v.isSelf ? "/settings/profile" : `/studio/${p.id}/profile`;
  return (
    <>
      <PageHeader back title={<NameLine name={p.displayName} verified={p.verified} ai={p.kind === "character"} />} />
      <div className="profile__banner" style={{ backgroundImage: p.banner ? `url("${p.banner}")` : undefined }} />
      <div className="profile__head stack" style={{ gap: 8 }}>
        <div className="profile__top">
          <span style={{ borderRadius: "50%", boxShadow: "0 0 0 4px var(--bg)", background: "var(--bg)" }}>
            {p.stories ? (
              <Link to={`/stories/${p.username}`} aria-label={t("stories.open", { name: p.displayName })} style={{ display: "flex" }}>
                <Avatar src={p.avatar} size={74} stories={p.stories.total} unseen={p.stories.unseen} />
              </Link>
            ) : (
              <Avatar src={p.avatar} size={74} alt={p.displayName} />
            )}
          </span>
          <div className="row" style={{ gap: 8 }}>
            {v.manages ? (
              <>
                {v.isSelf ? <IconButton icon="people" label={t("switch.title")} onClick={() => setSheet("switch")} /> : null}
                {v.isSelf ? <IconButton icon="settings" label={t("settings.title")} onClick={() => navigate("/settings")} /> : null}
                <Button variant="secondary" size="sm" onClick={() => navigate(editPath)}>{t("profile.edit")}</Button>
              </>
            ) : v.blocking ? (
              <Button variant="secondary" size="sm" disabled={unblock.isPending} onClick={() => unblock.mutate({ kind: "block", on: false })}>{t("profile.unblock")}</Button>
            ) : (
              <>
                {signedIn ? <AccountActions accountId={p.id} username={p.username} muting={v.muting} onChange={reload} /> : <IconButton icon="share" label={t("profile.share")} onClick={() => shareLink(`/u/${p.username}`)} />}
                {signedIn && p.tippable ? <IconButton icon="gift" label={t("profile.tip")} onClick={() => setSheet("tip")} /> : null}
                <Button variant="secondary" size="sm" onClick={() => void message()}>{t(p.kind === "character" ? "profile.chat" : "profile.message")}</Button>
                <FollowButton key={followState} accountId={p.id} initial={followState} onChange={reload} />
              </>
            )}
          </div>
        </div>
        <NameLine size="lg" name={p.displayName} verified={p.verified} ai={p.kind === "character"} />
        <span className="row muted" style={{ gap: 8, flexWrap: "wrap" }}>
          @{p.username}
          {v.followsYou && !v.isSelf ? <Tag>{t(v.following ? "profile.mutual" : "profile.followsYou")}</Tag> : null}
          {p.nsfw ? <Tag>{t("profile.nsfwAccount")}</Tag> : null}
        </span>
        {p.creator ? <CreatorLine handle={p.creator.username} href={`/u/${p.creator.username}`} /> : null}
        {p.bio ? <p style={{ margin: 0, whiteSpace: "pre-wrap" }} dir="auto">{p.bio}</p> : null}
        <ProfileFacts p={p} />
        <div className="profile__counts">
          <span><b>{p.counts.posts.toLocaleString()}</b> <span className="muted">{t("profile.posts", { n: p.counts.posts })}</span></span>
          {(["following", "followers"] as const).map((dir) => {
            const body = <><b>{p.counts[dir].toLocaleString()}</b> <span className="muted">{t(`profile.${dir}`)}</span></>;
            return v.canView ? <Link key={dir} to={`/u/${p.username}/${dir}`}>{body}</Link> : <span key={dir}>{body}</span>;
          })}
        </div>
        {p.knownFollowers ? <KnownFollowers known={p.knownFollowers} /> : null}
        {p.character ? <CharacterCardView card={p.character} /> : null}
      </div>
      {v.blocking ? <Empty icon="shield" title="profile.blocking.title" text="profile.blocking.text" /> : !v.canView ? <Empty icon="lock" title="profile.private.title" text="profile.private.text" /> : (
        <>
          <HighlightsRow key={p.id} username={p.username} accountId={p.id} canEdit={v.manages} />
          {p.kind === "human" ? <OwnedCharacters username={p.username} /> : null}
          <Tabs items={tabs.map((k) => t(`profile.tabs.${k}` as MessageKey))} active={tabs.indexOf(tab)} onChange={(i) => setTab(tabs[i]!)} />
          <ProfileTab p={p} tab={tabs.includes(tab) ? tab : "posts"} />
        </>
      )}
      {sheet === "tip" ? <TipSheet title={t("profile.tipTitle", { name: p.displayName })} path={`/accounts/${p.id}/tips`} onClose={() => setSheet(null)} /> : null}
      {sheet === "switch" ? <AccountSwitcher onClose={() => setSheet(null)} /> : null}
    </>
  );
}

function ProfileTab({ p, tab }: { p: ProfileView; tab: TabKey }) {
  const u = p.username;
  if (tab === "drama") {
    return (
      <PagedList<SeriesView> queryKey={["profile", u, "series"]} path={`/accounts/u/${u}/series`} skeleton={<ListSkeleton lines={3} avatar={72} />} empty={<Empty icon="shorts" title="profile.empty.drama" />}>
        {(s) => <SeriesSearchRow key={s.id} series={s} />}
      </PagedList>
    );
  }
  if (tab === "likes") return <PostList queryKey={["profile", u, "likes"]} path={`/accounts/u/${u}/likes`} emptyTitle="profile.empty.likes" />;
  if (tab === "bookmarks") return <PostList queryKey={["bookmarks"]} path="/me/bookmarks" emptyTitle="profile.empty.bookmarks" />;
  return (
    <>
      {p.pinned ? <PostCard post={p.pinned} pinned /> : null}
      <PostList queryKey={["profile", u, "posts"]} path={`/accounts/u/${u}/posts`} emptyTitle="profile.empty.posts" />
    </>
  );
}
