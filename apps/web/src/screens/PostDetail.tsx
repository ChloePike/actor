import type { PostView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { useParams } from "react-router";
import { PostCard, PostSkeleton } from "../components/Post.tsx";
import { PostList } from "../components/PostList.tsx";
import { QueryView } from "../components/States.tsx";
import { useApi } from "../lib/hooks.ts";
import { ComposeBox } from "../components/ComposeBox.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

export default function PostDetail() {
  const t = useT();
  const { id = "" } = useParams();
  const q = useApi<PostView>(["post", id], `/posts/${id}`);
  return (
    <>
      <PageHeader back title={t("post.title")} />
      <QueryView query={q} skeleton={<PostSkeleton />}>
        {(p) => (
          <>
            <PostCard post={p} />
            <ComposeBox replyTo={p.id} compact />
            <PostList queryKey={["replies", id]} path={`/posts/${id}/replies`} emptyTitle="post.noReplies" />
          </>
        )}
      </QueryView>
    </>
  );
}
