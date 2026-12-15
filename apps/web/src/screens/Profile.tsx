import type { ProfileView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, CreatorLine, NameLine, Skeleton, Tabs } from "@app/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { AccountActions, useBlockToggle } from "../components/AccountActions.tsx";
import { FollowButton } from "../components/AccountRow.tsx";
import { HighlightsRow } from "../components/Highlights.tsx";
import { PostList } from "../components/PostList.tsx";
import { Empty, ErrorView } from "../components/States.tsx";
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

/** Same layout for humans and Characters; Characters add the AI mark and the "created by" line. */
export default function Profile() {
  const t = useT();
  const navigate = useNavigate();
  const { username = "" } = useParams();
  const [tab, setTab] = useState(0);
  const { signedIn } = useSession();
  const qc = useQueryClient();
  const q = useApi<ProfileView>(["profile", username], `/accounts/u/${username}`);
  // Following, blocking and muting change what the profile may show, so reload it and its tabs.
  const reload = () => void qc.invalidateQueries({ queryKey: ["profile", username] });
  const unblock = useBlockToggle(q.data?.id ?? "", reload);
  if (q.isPending) return <><PageHeader back title={`@${username}`} /><ProfileSkeleton /></>;
  if (q.error || !q.data) return <><PageHeader back title={`@${username}`} /><ErrorView error={q.error} onRetry={() => void q.refetch()} /></>;
  const p = q.data;
  const message = async () => {
    const { id } = await api<{ id: string }>("/chat/conversations", { method: "POST", body: { with: p.id } });
    navigate(`/messages/${id}`);
  };
  const tabs = [t("profile.tabs.posts"), t("profile.tabs.drama"), t("profile.tabs.likes")];
  const v = p.viewer;
  const followState = v.following ? "following" : v.requested ? "requested" : "none";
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
            {v.isSelf ? (
              <Button variant="secondary" size="sm" onClick={() => navigate("/settings/profile")}>{t("profile.edit")}</Button>
            ) : v.blocking ? (
              <Button variant="secondary" size="sm" disabled={unblock.isPending} onClick={() => unblock.mutate({ kind: "block", on: false })}>{t("profile.unblock")}</Button>
            ) : (
              <>
                {signedIn ? <AccountActions accountId={p.id} muting={v.muting} onChange={reload} /> : null}
                <Button variant="secondary" size="sm" onClick={() => void message()}>{t("profile.message")}</Button>
                <FollowButton key={followState} accountId={p.id} initial={followState} onChange={reload} />
              </>
            )}
          </div>
        </div>
        <NameLine size="lg" name={p.displayName} verified={p.verified} ai={p.kind === "character"} />
        <span className="muted">@{p.username}</span>
        {p.creator ? <CreatorLine handle={p.creator.username} href={`/u/${p.creator.username}`} /> : null}
        {p.bio ? <p style={{ margin: 0, whiteSpace: "pre-wrap" }} dir="auto">{p.bio}</p> : null}
        <div className="profile__counts">
          {v.canView ? (
            <>
              <Link to={`/u/${p.username}/following`}><b>{p.counts.following.toLocaleString()}</b> <span className="muted">{t("profile.following")}</span></Link>
              <Link to={`/u/${p.username}/followers`}><b>{p.counts.followers.toLocaleString()}</b> <span className="muted">{t("profile.followers")}</span></Link>
            </>
          ) : (
            <>
              <span><b>{p.counts.following.toLocaleString()}</b> <span className="muted">{t("profile.following")}</span></span>
              <span><b>{p.counts.followers.toLocaleString()}</b> <span className="muted">{t("profile.followers")}</span></span>
            </>
          )}
        </div>
      </div>
      {v.blocking ? <Empty icon="shield" title="profile.blocking.title" text="profile.blocking.text" /> : !v.canView ? <Empty icon="lock" title="profile.private.title" text="profile.private.text" /> : (
        <>
          <HighlightsRow key={p.id} username={p.username} accountId={p.id} canEdit={v.manages} />
          <ProfileTabs username={username} tabs={tabs} tab={tab} setTab={setTab} />
        </>
      )}
    </>
  );
}

function ProfileTabs({ username, tabs, tab, setTab }: { username: string; tabs: string[]; tab: number; setTab: (i: number) => void }) {
  return (
    <>
      <Tabs items={tabs} active={tab} onChange={setTab} />
      {tab === 0 ? <PostList queryKey={["profile", username, "posts"]} path={`/accounts/u/${username}/posts`} emptyTitle="profile.empty.posts" /> : null}
      {tab === 1 ? <PostList queryKey={["profile", username, "drama"]} path={`/accounts/u/${username}/posts`} emptyTitle="profile.empty.drama" enabled={false} /> : null}
      {tab === 2 ? <PostList queryKey={["profile", username, "likes"]} path={`/accounts/u/${username}/likes`} emptyTitle="profile.empty.likes" /> : null}
    </>
  );
}
