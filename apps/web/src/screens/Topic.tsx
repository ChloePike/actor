import type { TopicView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, IconButton, Skeleton, Tabs } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useParams } from "react-router";
import { shareLink } from "../components/AccountActions.tsx";
import { PostGrid } from "../components/ProfileParts.tsx";
import { Empty } from "../components/States.tsx";
import { api, ApiError } from "../lib/api.ts";
import { compactNumber } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

const TABS = [
  { label: "topic.tabs.top", path: "top" },
  { label: "topic.tabs.latest", path: "posts" },
] as const;

/**
 * Topic page: follow the topic (its posts then reach For you), top and latest posts with the hashtag. A header error
 * falls back to the bare tag; the lists have their own states. A blocked topic answers not_found and shows as
 * unavailable.
 */
export default function Topic() {
  const t = useT();
  const { tag = "" } = useParams();
  const [tab, setTab] = useState(0);
  const enc = encodeURIComponent(tag);
  const info = useApi<TopicView>(["topic", tag], `/topics/${enc}`);
  const { path } = TABS[tab]!;
  const unavailable = info.error instanceof ApiError && info.error.code === "not_found";
  const { signedIn } = useSession();
  const qc = useQueryClient();
  const follow = useMutation({
    mutationFn: (on: boolean) => api(`/topics/${enc}/follow`, { method: on ? "PUT" : "DELETE" }),
    onSuccess: (_r, on) => qc.setQueryData<TopicView>(["topic", tag], (d) => (d ? { ...d, following: on, followers: Math.max(0, (d.followers ?? 0) + (on ? 1 : -1)) } : d)),
  });
  const following = !!info.data?.following;
  return (
    <>
      <PageHeader back title={t("topic.title")} trailing={<IconButton variant="plain" icon="share" label={t("post.share")} onClick={() => shareLink(`/t/${enc}`)} />} />
      <div className="topic-head">
        <div className="grow">
          <div className="topic-head__tag" dir="auto">#{info.data?.tag ?? tag}</div>
          {info.isPending ? (
            <Skeleton width="30%" height={14} />
          ) : info.data ? (
            <div className="topic-head__count">{t("topic.stats", { posts: compactNumber(info.data.posts), followers: (info.data.followers ?? 0).toLocaleString() })}</div>
          ) : null}
        </div>
        {signedIn && info.data && !unavailable ? (
          <Button variant={following ? "secondary" : "primary"} disabled={follow.isPending} onClick={() => follow.mutate(!following)}>
            {t(following ? "topic.following" : "topic.follow")}
          </Button>
        ) : signedIn && info.isPending ? <span className="rail-skel__btn" style={{ width: 96, height: 40 }} aria-hidden /> : null}
      </div>
      {follow.error ? <div role="alert" className="page-section" style={{ color: "var(--unread)" }}>{t(follow.error instanceof ApiError ? follow.error.messageKey : "common.error.title")}</div> : null}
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
