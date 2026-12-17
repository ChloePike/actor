import type { ProfileView, SeriesView } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Avatar, Button, EmptyState, IconButton, NameLine, Skeleton, Tabs, Tag } from "@app/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { AccountActions, shareLink, useBlockToggle } from "../components/AccountActions.tsx";
import { FollowButton } from "../components/AccountRow.tsx";
import { SeriesListRow } from "../components/Series.tsx";
import { ImageViewer } from "../components/ImageViewer.tsx";
import { HighlightsRow } from "../components/Highlights.tsx";
import { PagedList } from "../components/PagedList.tsx";
import { PostList } from "../components/PostList.tsx";
import { PostSkeleton } from "../components/Post.tsx";
import { ActingIn, CharacterCardView, KnownFollowers, NsfwGate, OwnedCharacters, ProfileFacts, SubscribeBell } from "../components/ProfileParts.tsx";
import { Empty, ErrorView, ListSkeleton } from "../components/States.tsx";
import { TipSheet } from "../components/TipSheet.tsx";
import { useSession } from "../lib/session.tsx";
import { api, refused } from "../lib/api.ts";
import { compactNumber } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";
import { Linkify } from "../components/Linkify.tsx";
import { ShortGrid } from "../components/Shorts.tsx";

/** Board SkProfile: banner, avatar and button, the name block, three tabs and the post grid */
function ProfileSkeleton() {
  return (
    <div aria-hidden>
      <div className="profile__banner" />
      <div className="profile__actions">
        <span className="profile__avatar"><Skeleton circle height={92} /></span>
        <span className="rail-skel__btn" style={{ width: 88, height: 40 }} />
      </div>
      <div className="stack" style={{ padding: "12px 16px 16px" }}>
        <Skeleton width={150} height={16} />
        <Skeleton width={90} height={10} />
        <Skeleton width="92%" height={12} />
        <Skeleton width="60%" height={12} />
        <Skeleton width={160} height={10} />
      </div>
      <div className="profile-skel__tabs">{[0, 1, 2].map((i) => <span key={i}><Skeleton width={48} height={12} /></span>)}</div>
      {Array.from({ length: 3 }, (_, i) => <PostSkeleton key={i} />)}
    </div>
  );
}

type TabKey = "posts" | "shorts" | "drama" | "likes" | "bookmarks";

/** Same layout for humans and Characters; Characters add the AI mark, "created by" and their card, humans their Characters. */
export default function Profile() {
  const t = useT();
  const navigate = useNavigate();
  const { username = "" } = useParams();
  const [tab, setTab] = useState<TabKey>("posts");
  const [sheet, setSheet] = useState<"tip" | null>(null);
  const [nsfwOk, setNsfwOk] = useState(false);
  const [photo, setPhoto] = useState(false);
  const { signedIn, me } = useSession();
  const qc = useQueryClient();
  const q = useApi<ProfileView>(["profile", username], `/accounts/u/${username}`);
  // Following, blocking and muting change what the profile may show, so reload it and its tabs.
  const reload = () => void qc.invalidateQueries({ queryKey: ["profile", username] });
  const unblock = useBlockToggle(q.data?.id ?? "", reload);
  if (q.isPending) return <><PageHeader back title={`@${username}`} /><ProfileSkeleton /></>;
  if (!q.data || refused(q.error)) return <><PageHeader back title={`@${username}`} /><ErrorView error={q.error} onRetry={() => void q.refetch()} /></>;
  const p = q.data;
  const v = p.viewer;
  const gated = p.nsfw && !v.manages && !nsfwOk && !!me && me.nsfwDisplay !== "show";
  const message = async () => {
    const { id } = await api<{ id: string }>("/chat/conversations", { method: "POST", body: { with: p.id } });
    navigate(`/messages/${id}`);
  };
  const tabs: TabKey[] = ["posts", "shorts", "drama", ...(!p.likesPrivate || v.manages ? (["likes"] as const) : []), ...(v.isSelf ? (["bookmarks"] as const) : [])];
  const followState = v.following ? "following" : v.requested ? "requested" : "none";
  const editPath = v.isSelf ? "/settings/profile" : `/studio/${p.id}/profile`;
  const more = v.isSelf ? (
    <IconButton variant="plain" icon="more" label={t("profile.settings")} onClick={() => navigate("/settings")} />
  ) : signedIn && !v.manages ? (
    <AccountActions accountId={p.id} username={p.username} muting={v.muting} onChange={reload} />
  ) : null;
  return (
    <>
      <PageHeader back={!v.isSelf} title={p.displayName} subtitle={v.canView && !v.blocking ? t("profile.postCount", { n: p.counts.posts }) : undefined} trailing={more} />
      <div className="profile__banner" style={{ backgroundImage: p.banner ? `url("${p.banner}")` : undefined }} />
      <div className="profile__actions">
        <span className="profile__avatar">
          {p.stories && !v.blocking ? (
            <Link to={`/stories/${p.username}`} aria-label={t("stories.open", { name: p.displayName })} style={{ display: "flex" }}>
              <Avatar src={p.avatar} size={92} stories={p.stories.total} unseen={p.stories.unseen} />
            </Link>
          ) : (
            <button type="button" className="profile__photo" disabled={!p.avatar} aria-label={t("profile.openAvatar", { name: p.displayName })} onClick={() => setPhoto(true)}>
              <Avatar src={p.avatar} size={92} />
            </button>
          )}
          {photo && p.avatar ? <ImageViewer images={[{ kind: "image", url: p.avatar, width: 0, height: 0 }]} thumb={() => undefined} start={0} onClose={() => setPhoto(false)} /> : null}
        </span>
        {v.manages ? (
          <>
            <IconButton icon="share" label={t("profile.share")} onClick={() => shareLink(`/u/${p.username}`)} />
            <Button variant="secondary" onClick={() => navigate(editPath)}>{t("profile.edit")}</Button>
          </>
        ) : v.blocking ? (
          <Button variant="secondary" disabled={unblock.isPending} onClick={() => unblock.mutate({ kind: "block", on: false })}>{t("profile.unblock")}</Button>
        ) : (
          <>
            {!signedIn ? <IconButton icon="share" label={t("profile.share")} onClick={() => shareLink(`/u/${p.username}`)} /> : null}
            {signedIn && !gated && v.canView ? <IconButton icon="message" label={t(p.kind === "character" ? "profile.chat" : "profile.message")} onClick={() => void message()} /> : null}
            {signedIn && p.tippable && !gated ? <IconButton icon="gift" label={t("profile.tip")} onClick={() => setSheet("tip")} /> : null}
            {signedIn && !gated && v.canView ? <SubscribeBell key={p.id} accountId={p.id} initial={v.subscribed} /> : null}
            <FollowButton key={followState} accountId={p.id} initial={followState} size="md" onChange={reload} />
          </>
        )}
      </div>
      <div className="profile__head">
        <NameLine size="lg" name={p.displayName} verified={p.verified} ai={p.kind === "character"} />
        <div className="profile__handle">
          <span>@{p.username}</span>
          {v.followsYou && !v.isSelf ? <Tag>{t(v.following ? "profile.mutual" : "profile.followsYou")}</Tag> : null}
          {p.nsfw ? <Tag>{t("profile.nsfwAccount")}</Tag> : null}
        </div>
        {p.bio && !v.blocking && !gated ? <p className="profile__bio" dir="auto"><Linkify text={p.bio} links={p.links} /></p> : null}
        <ProfileFacts p={p} />
        <div className="profile__counts">
          {(["following", "followers"] as const).map((dir) => {
            const body = <><b>{compactNumber(p.counts[dir])}</b> {t(`profile.${dir}`)}</>;
            return v.canView && !v.blocking ? <Link key={dir} to={`/u/${p.username}/${dir}`}>{body}</Link> : <span key={dir}>{body}</span>;
          })}
        </div>
        {p.knownFollowers && !v.blocking ? <KnownFollowers known={p.knownFollowers} /> : null}
      </div>
      {v.blocking ? (
        <>
          <div className="profile__sep" />
          <EmptyState title={t("profile.blocking.title", { username: p.username })} text={t("profile.blocking.text")} />
        </>
      ) : gated ? (
        <>
          <div className="profile__sep" />
          <NsfwGate allowed={!!me?.nsfwAllowed} onContinue={() => setNsfwOk(true)} />
        </>
      ) : !v.canView ? (
        <>
          <div className="profile__sep" />
          <Empty icon="lock" title="profile.private.title" text="profile.private.text" />
        </>
      ) : (
        <>
          {p.character ? <div style={{ padding: "16px 16px 0" }}><CharacterCardView card={p.character} /></div> : null}
          <HighlightsRow key={p.id} username={p.username} accountId={p.id} canEdit={v.manages} />
          {p.kind === "human" ? <OwnedCharacters username={p.username} self={v.isSelf} /> : <ActingIn username={p.username} onAll={() => setTab("drama")} />}
          <div className="profile__tabs">
            <Tabs items={tabs.map((k) => t(`profile.tabs.${k}` as MessageKey))} active={tabs.indexOf(tab)} onChange={(i) => setTab(tabs[i]!)} />
          </div>
          <ProfileTab p={p} tab={tabs.includes(tab) ? tab : "posts"} />
        </>
      )}
      {sheet === "tip" ? <TipSheet to={p} path={`/accounts/${p.id}/tips`} onClose={() => setSheet(null)} /> : null}
    </>
  );
}

function ProfileTab({ p, tab }: { p: ProfileView; tab: TabKey }) {
  const u = p.username;
  if (tab === "shorts") return <ShortGrid username={u} />;
  if (tab === "drama") {
    return (
      <PagedList<SeriesView> queryKey={["profile", u, "series"]} path={`/accounts/u/${u}/series`} skeleton={<ListSkeleton lines={3} avatar={72} />} empty={<Empty icon="shorts" title="profile.empty.drama" />}>
        {(s) => <SeriesListRow key={s.id} series={s} />}
      </PagedList>
    );
  }
  if (tab === "likes") return <PostList queryKey={["profile", u, "likes"]} path={`/accounts/u/${u}/likes`} emptyTitle="profile.empty.likes" />;
  if (tab === "bookmarks") return <PostList queryKey={["bookmarks"]} path="/me/bookmarks" emptyTitle="profile.empty.bookmarks" />;
  return <PostList queryKey={["profile", u, "posts"]} path={`/accounts/u/${u}/posts`} pinned={p.pinned} emptyTitle="profile.empty.posts" emptyText="profile.empty.postsText" />;
}
