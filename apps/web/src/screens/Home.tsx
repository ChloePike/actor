import { useT } from "@app/i18n/react";
import { Avatar, IconButton, Tabs } from "@app/ui";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { PostList } from "../components/PostList.tsx";
import { StoryBar } from "../components/StoryBar.tsx";
import { PageHeader } from "../layout/AppShell.tsx";
import { useSession } from "../lib/session.tsx";

export default function Home() {
  const t = useT();
  const navigate = useNavigate();
  const { me } = useSession();
  const [tab, setTab] = useState(0);
  const tabs = <Tabs items={[t("home.tabs.forYou"), t("home.tabs.following")]} active={tab} onChange={setTab} />;
  return (
    <>
      <PageHeader>
        {/* Mobile (board HomeMobile): own avatar, the tabs and search in one 48px bar */}
        <div className="home-top">
          <Link to={me?.username ? `/u/${me.username}` : "/me"} aria-label={t("nav.profile")} className="home-top__me">
            <Avatar src={me?.avatar} size={32} alt={me?.displayName} />
          </Link>
          {tabs}
          <IconButton variant="plain" icon="search" label={t("explore.search")} onClick={() => navigate("/explore")} />
        </div>
        <div className="home-tabs">{tabs}</div>
      </PageHeader>
      <StoryBar />
      {tab === 0 ? (
        <PostList queryKey={["feed", "for-you"]} path="/feed/for-you" emptyTitle="home.empty.title" emptyText="home.empty.text" />
      ) : (
        <PostList queryKey={["feed", "following"]} path="/feed/following" emptyTitle="home.empty.title" emptyText="home.empty.text" />
      )}
    </>
  );
}
