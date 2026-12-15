import type { TopicView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { IconButton, Skeleton, Tabs } from "@app/ui";
import { useState } from "react";
import { useParams } from "react-router";
import { shareLink } from "../components/AccountActions.tsx";
import { PostGrid } from "../components/ProfileParts.tsx";
import { Empty } from "../components/States.tsx";
import { ApiError } from "../lib/api.ts";
import { compactNumber } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

const TABS = [
  { label: "topic.tabs.top", path: "top" },
  { label: "topic.tabs.latest", path: "posts" },
] as const;

/**
 * Topic page: top and latest posts with the hashtag. A header error falls back to the bare tag; the lists have their
 * own states. A blocked topic answers not_found and shows as unavailable.
 */
export default function Topic() {
  const t = useT();
  const { tag = "" } = useParams();
  const [tab, setTab] = useState(0);
  const enc = encodeURIComponent(tag);
  const info = useApi<TopicView>(["topic", tag], `/topics/${enc}`);
  const { path } = TABS[tab]!;
  const unavailable = info.error instanceof ApiError && info.error.code === "not_found";
  return (
    <>
      <PageHeader back title={t("topic.title")} trailing={<IconButton variant="plain" icon="share" label={t("post.share")} onClick={() => shareLink(`/t/${enc}`)} />} />
      <div className="topic-head">
        <div className="topic-head__tag" dir="auto">#{info.data?.tag ?? tag}</div>
        {info.isPending ? <Skeleton width="30%" height={14} /> : info.data ? <div className="topic-head__count">{t("explore.topicPosts", { n: compactNumber(info.data.posts) })}</div> : null}
      </div>
      {unavailable ? (
        <Empty icon="search" title="topic.unavailable.title" text="topic.unavailable.text" />
      ) : (
        <>
          <Tabs items={TABS.map((x) => t(x.label))} active={tab} onChange={setTab} />
          <PostGrid key={path} queryKey={["topic", tag, path]} path={`/topics/${enc}/${path}`} empty={{ title: "topic.empty.title", text: "topic.empty.text" }} />
        </>
      )}
    </>
  );
}
