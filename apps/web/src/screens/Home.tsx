import { useT } from "@app/i18n/react";
import { Avatar, IconButton, Mascot, Tabs } from "@app/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { PostList } from "../components/PostList.tsx";
import { PullToRefresh } from "../components/PullToRefresh.tsx";
import { StoryBar } from "../components/StoryBar.tsx";
import { PageHeader } from "../layout/AppShell.tsx";
import { onFeedHeld, showHeldFeed } from "../lib/persist.ts";
import { realtime } from "../lib/realtime.ts";
import { useRequireAccount, useSession } from "../lib/session.tsx";

export default function Home() {
  const t = useT();
  const navigate = useNavigate();
  const { me } = useSession();
  const [tab, setTab] = useState(0);
  const needAccount = useRequireAccount();
  const qc = useQueryClient();
  // Board HomeNew: the hub announces posts fanned out to this account since the feed loaded
  const [fresh, setFresh] = useState(0);
  useEffect(() => realtime.on((f) => {
    if (f.body.case === "feedHint") {
      const n = f.body.value.newItems;
      setFresh((x) => x + n);
    }
  }), []);
  useEffect(() => onFeedHeld((n) => setFresh((x) => x + n)), []);
  const showFresh = () => {
    setFresh(0);
    window.scrollTo({ top: 0, behavior: "smooth" });
    if (tab === 0 && showHeldFeed()) return;
    void qc.resetQueries({ queryKey: ["feed", tab === 0 ? "for-you" : "following"] });
  };
  const refresh = () => {
    setFresh(0);
    return Promise.all([qc.refetchQueries({ queryKey: ["feed", tab === 0 ? "for-you" : "following"] }), qc.refetchQueries({ queryKey: ["stories"] })]);
  };
  const tabs = <Tabs items={[t("home.tabs.forYou"), t("home.tabs.following")]} active={tab} onChange={(i) => (i === 0 || needAccount()) && setTab(i)} />;
  return (
    <>
      <PageHeader>
        {/* Phones, like x.com: own avatar, the logo and search above the tabs */}
        <div className="home-top">
          <Link to={me?.username ? `/u/${me.username}` : "/me"} aria-label={t("nav.profile")} className="home-top__me">
            <Avatar src={me?.avatar} size={32} alt={me?.displayName} />
          </Link>
          <Link to="/" className="home-top__logo" aria-label={t("login.brand")}><Mascot /></Link>
          <IconButton variant="plain" icon="search" label={t("explore.search")} onClick={() => navigate("/explore")} />
        </div>
        {tabs}
      </PageHeader>
      {/* Like x.com: a full-width row at the top of the timeline */}
      {fresh ? (
        <button type="button" className="feed-fresh" onClick={showFresh}>
          {t("home.newPosts", { n: fresh })}
        </button>
      ) : null}
      <PullToRefresh onRefresh={refresh}>
        <StoryBar />
        {tab === 0 ? (
          <PostList queryKey={["feed", "for-you"]} path="/feed/for-you" emptyTitle="home.empty.title" emptyText="home.empty.text" />
        ) : (
          <PostList queryKey={["feed", "following"]} path="/feed/following" emptyTitle="home.empty.title" emptyText="home.empty.text" />
        )}
      </PullToRefresh>
    </>
  );
}
