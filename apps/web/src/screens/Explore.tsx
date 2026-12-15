import type { PostView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { SearchField, Tabs } from "@app/ui";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { PostCard, PostSkeleton } from "../components/Post.tsx";
import { PostList } from "../components/PostList.tsx";
import { Empty, QueryView } from "../components/States.tsx";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

export default function Explore() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const [draft, setDraft] = useState(q);
  const [tab, setTab] = useState(0);
  const results = useApi<{ items: PostView[] }>(["search", q], `/search/posts?q=${encodeURIComponent(q)}`, q.length >= 3);
  return (
    <>
      <PageHeader>
        <form className="page-section" onSubmit={(e) => { e.preventDefault(); setParams(draft ? { q: draft } : {}); }}>
          <SearchField placeholder={t("explore.search")} value={draft} onChange={setDraft} />
        </form>
        {!q ? <Tabs items={[t("explore.tabs.trending"), t("explore.tabs.characters"), t("explore.tabs.topics"), t("explore.tabs.drama")]} active={tab} onChange={setTab} /> : null}
      </PageHeader>
      {q ? (
        <QueryView query={results} skeleton={<PostSkeleton />} empty={(d) => (d.items.length ? null : <Empty icon="search" title="explore.noResults" />)}>
          {(d) => d.items.map((p) => <PostCard key={p.id} post={p} />)}
        </QueryView>
      ) : (
        <PostList queryKey={["feed", "for-you"]} path="/feed/for-you" emptyTitle="home.empty.title" />
      )}
    </>
  );
}
