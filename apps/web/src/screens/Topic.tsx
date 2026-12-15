import type { TopicView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Skeleton } from "@app/ui";
import { useParams } from "react-router";
import { PostList } from "../components/PostList.tsx";
import { compactNumber } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

/** Topic page: latest posts with the hashtag. A header error falls back to the bare tag; the list has its own states. */
export default function Topic() {
  const t = useT();
  const { tag = "" } = useParams();
  const enc = encodeURIComponent(tag);
  const info = useApi<TopicView>(["topic", tag], `/topics/${enc}`);
  return (
    <>
      <PageHeader back title={t("topic.title")} />
      <div className="page-section stack" style={{ gap: 2 }}>
        <b style={{ fontSize: 20 }} dir="auto">#{info.data?.tag ?? tag}</b>
        {info.isPending ? <Skeleton width="30%" /> : info.data ? <span className="muted">{t("explore.topicPosts", { n: compactNumber(info.data.posts) })}</span> : null}
      </div>
      <PostList queryKey={["topic", tag, "posts"]} path={`/topics/${enc}/posts`} emptyTitle="topic.empty.title" emptyText="topic.empty.text" />
    </>
  );
}
