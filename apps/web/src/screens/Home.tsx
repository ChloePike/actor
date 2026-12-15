import { useT } from "@app/i18n/react";
import { Tabs } from "@app/ui";
import { useState } from "react";
import { PostList } from "../components/PostList.tsx";
import { StoryBar } from "../components/StoryBar.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

export default function Home() {
  const t = useT();
  const [tab, setTab] = useState(0);
  return (
    <>
      <PageHeader>
        <Tabs items={[t("home.tabs.forYou"), t("home.tabs.following")]} active={tab} onChange={setTab} />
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
